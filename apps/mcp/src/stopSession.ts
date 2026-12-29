import type { CommandId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";

import { BridgeError, type T3Environment } from "./environment.ts";
import { type SessionState, threadState } from "./status.ts";

const ACTIVE_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);
const BUSY_STATES = new Set<SessionState>(["queued", "starting", "running", "waiting"]);

/**
 * The run a Stop ends as far as the thread's recent window shows: the newest active one, else the
 * last executed one while its background work still runs.
 */
function interruptibleRunId(projection: OrchestrationV2ThreadProjection) {
  const active = projection.runs.findLast((run) => ACTIVE_RUN_STATUSES.has(run.status));
  if (active !== undefined) return active.id;
  const latestRun = projection.runs.findLast((run) => run.status !== "queued");
  const backgroundWork = derivePendingBackgroundWork({
    latestRun,
    providerThreads: projection.providerThreads,
    turnItems: projection.turnItems,
    activeProviderThreadId: projection.thread.activeProviderThreadId,
    runs: projection.runs,
  });
  return backgroundWork.length > 0 ? latestRun?.id : undefined;
}

/** Whether the session does or awaits anything that could still wake its agent. */
const hasWork = Effect.fn("hasWork")(function* (
  environment: T3Environment,
  projection: OrchestrationV2ThreadProjection,
) {
  const { thread } = projection;
  if (
    BUSY_STATES.has(threadState(projection)) ||
    interruptibleRunId(projection) !== undefined ||
    thread.limitRecovery?.autoResume === true ||
    (thread.pullRequests ?? []).some((link) => link.watch !== undefined)
  ) {
    return true;
  }
  // The shell also counts commands that started before the projection's recent window.
  const shell = yield* environment.shell;
  const row = shell.threads.find((candidate) => candidate.id === thread.id);
  return (row?.pendingBackgroundTasks ?? []).length > 0;
});

/** T3 Code's Stop. As in the UI, queued messages are held rather than started next. */
export const stopSession = Effect.fn("stopSession")(function* (
  environment: T3Environment,
  projection: OrchestrationV2ThreadProjection,
  commandId: CommandId,
) {
  const common = { commandId, threadId: projection.thread.id };
  const config = yield* environment.serverConfig;
  if (config.environment.capabilities.threadStop === true) {
    if (!(yield* hasWork(environment, projection))) return "already_inactive" as const;
    yield* environment.dispatch({ ...common, type: "thread.stop" });
    return "stop_requested" as const;
  }
  const runId = interruptibleRunId(projection);
  if (runId === undefined) {
    const state = threadState(projection);
    if (state === "running" || state === "waiting" || state === "starting") {
      return yield* new BridgeError({
        code: "interrupt_not_applicable",
        state,
        message:
          "This session's work is not a run T3 can stop. Call get_session_status before retrying stop.",
      });
    }
    return "already_inactive" as const;
  }
  yield* environment.dispatch({ ...common, type: "run.interrupt", runId, holdQueue: true });
  return "stop_requested" as const;
});

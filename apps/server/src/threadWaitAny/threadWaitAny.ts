import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  ORCHESTRATOR_MCP_RUNNING_TASK_NEXT,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { turnItemCanChangeUserWait } from "@t3tools/shared/agentAwareness";
import {
  backgroundWorkHoldsCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { readCaller, threadNotFound, unavailable } from "../mcp/threadAccess.ts";
import {
  type ThreadWaitAnyInput,
  type ThreadWaitAnyOutcome,
  type ThreadWaitAnyResult,
  ThreadWaitAnyTool,
} from "../mcp/toolkits/threadWaitAny/tools.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";

// Like t3_thread_wait: return before MCP client timeouts and T3 Connect's ~100 s idle drop.
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 45_000;

type Threads = ThreadManagementService.ThreadManagementService["Service"];

/**
 * What a thread has to report, or nothing while it is still working. A thread
 * holding on work it awaits is still working, as the sidebar and task map show it.
 * `token` names the outcome, so the cursor can tell a new one from one delivered.
 */
function threadOutcome(
  shell: OrchestrationV2ThreadShell,
): (Omit<ThreadWaitAnyOutcome, "environmentId"> & { readonly token: string }) | undefined {
  const request = shell.pendingRuntimeRequest;
  const working =
    shell.activeRunId !== null ||
    (shell.status !== "idle" && !ThreadManagementService.isTerminalRunStatus(shell.status)) ||
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []);
  // Async questions and link cards stay open after their run ends, so they must not hide how it
  // ended. Link cards are user-only and marked blocking; secret cards last only as long as their run.
  const outlivesRun = request?.blocking === false || request?.userOnly === true;
  if (request !== null && (working || !outlivesRun)) {
    return {
      threadId: shell.id,
      runId: shell.activeRunId ?? shell.latestRunId,
      status: "waiting",
      request: request.kind,
      token: `ask:${request.id}`,
    };
  }
  if (working) return undefined;
  return shell.latestRunId === null
    ? { threadId: shell.id, runId: null, status: "idle", token: "idle" }
    : {
        threadId: shell.id,
        runId: shell.latestRunId,
        status: shell.status,
        ...(request === null ? {} : { request: request.kind }),
        token: `run:${shell.latestRunId}:${shell.status}`,
      };
}

/** A few base-36 characters per thread, so a model copies the cursor without mistakes. */
const shortHash = (text: string) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(36);
};

/** Thread ids are unique across environments, so a peer's cursor entries merge as they are. */
export const cursorKey = (threadId: ThreadId) => shortHash(threadId);

const invalidCursor = new OrchestratorMcpFailure({
  code: "invalid_request",
  message:
    "`cursor` is not one this tool returned. Pass the last result's `cursor`, or leave it out.",
});

const parseCursor = (cursor: string | undefined) => {
  const seen = new Map<string, string>();
  if (cursor === undefined || cursor === "") return Effect.succeed(seen);
  for (const entry of cursor.split(",")) {
    const match = /^([0-9a-z]+):([0-9a-z]+)$/.exec(entry);
    if (match === null) return Effect.fail(invalidCursor);
    seen.set(match[1]!, match[2]!);
  }
  return Effect.succeed(seen);
};

const formatCursor = (seen: ReadonlyMap<string, string>, threadIds: ReadonlyArray<ThreadId>) =>
  threadIds
    .flatMap((threadId) => {
      const key = cursorKey(threadId);
      const value = seen.get(key);
      return value === undefined ? [] : [`${key}:${value}`];
    })
    .join(",");

// Secret and link cards wait for the person without a runtime request, and background work can end
// through a turn item or a pull request watch alone.
const wakes = ({ event }: OrchestrationV2StoredEvent) =>
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type === "provider-thread.updated" ||
  event.type === "thread.pull-request-link-updated" ||
  event.type === "thread.pull-request-synced" ||
  event.type === "thread.deleted" ||
  (event.type === "turn-item.updated" &&
    (turnItemCanChangeUserWait(event.payload) ||
      turnItemUpdateCanEndBackgroundWork(event.payload)));

const readShells = (
  threads: Threads,
  scope: McpInvocationScope,
  threadIds: ReadonlyArray<ThreadId>,
) =>
  Effect.forEach(
    threadIds,
    (threadId) =>
      threads.getThreadShell(threadId).pipe(
        Effect.mapError(unavailable),
        Effect.filterOrElse(
          (shell): shell is OrchestrationV2ThreadShell =>
            shell !== null && shell.deletedAt === null,
          () => threadNotFound(threads, scope, threadId, `Thread ${threadId} was not found.`),
        ),
      ),
    { concurrency: "unbounded" },
  );

/** The local threads with an outcome the cursor has not seen, and every shell read. */
const evaluateLocal = Effect.fnUntraced(function* (
  threads: Threads,
  scope: McpInvocationScope,
  threadIds: ReadonlyArray<ThreadId>,
  seen: ReadonlyMap<string, string>,
) {
  const shells = yield* readShells(threads, scope, threadIds);
  const ready = shells.flatMap((shell) => {
    const outcome = threadOutcome(shell);
    return outcome === undefined || seen.get(cursorKey(shell.id)) === shortHash(outcome.token)
      ? []
      : [outcome];
  });
  return { shells, ready };
});

/** Resolves once a local thread has something new; the caller reads it again for what. */
const waitLocal = Effect.fn("ThreadWaitAny.waitLocal")(function* (
  threads: Threads,
  scope: McpInvocationScope,
  threadIds: ReadonlyArray<ThreadId>,
  seen: ReadonlyMap<string, string>,
) {
  // Taken before the first read, so an update between that read and the subscription still replays.
  const afterSequences = yield* Effect.forEach(
    threadIds,
    (threadId) => threads.getThreadEventSequence(threadId).pipe(Effect.mapError(unavailable)),
    { concurrency: "unbounded" },
  );
  const none = { ready: [], delivered: [] } as const;
  if ((yield* evaluateLocal(threads, scope, threadIds, seen)).ready.length > 0) return none;
  yield* Stream.mergeAll(
    threadIds.map((threadId, index) =>
      threads.streamStoredEventsFrom({ threadId, afterSequence: afterSequences[index]! }),
    ),
    { concurrency: "unbounded" },
  ).pipe(
    Stream.mapError(unavailable),
    Stream.filter(wakes),
    Stream.mapEffect(({ event }) => evaluateLocal(threads, scope, [event.threadId], seen)),
    Stream.filter(({ ready }) => ready.length > 0),
    Stream.runHead,
  );
  return none;
});

/** The same tool on the linked environment, asked again until the caller's timeout ends it. */
const waitRemote = Effect.fn("ThreadWaitAny.waitRemote")(function* (
  forwarding: PeerForwarding.PeerForwarding["Service"],
  scope: McpInvocationScope,
  environmentId: EnvironmentId,
  threadIds: ReadonlyArray<ThreadId>,
  seen: ReadonlyMap<string, string>,
  timeoutMs: number,
) {
  while (true) {
    const result = yield* forwarding.call(scope, ThreadWaitAnyTool, environmentId, {
      threads: threadIds.map((threadId) => ({ threadId })),
      cursor: formatCursor(seen, threadIds),
      timeoutMs,
    });
    if (result.ready.length === 0) continue;
    return {
      ready: result.ready.map((outcome) => ({ ...outcome, environmentId })),
      delivered: [...(yield* parseCursor(result.cursor))],
    };
  }
});

/**
 * Whether ending the turn loses nothing: every thread still at work is a task of the caller's that
 * owes it a completion, and none needs an answer first.
 */
const wakesCaller = Effect.fnUntraced(function* (
  threads: Threads,
  callerId: ThreadId,
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
) {
  const unfinished = shells.filter(
    (shell) => (threadOutcome(shell)?.status ?? "waiting") === "waiting",
  );
  if (unfinished.length === 0) return false;
  if (unfinished.some((shell) => shell.pendingRuntimeRequest !== null)) return false;
  const { subagents } = yield* threads
    .getThreadRecords(callerId, ["subagents"], {
      subagentChildThreadIds: unfinished.map((shell) => shell.id),
    })
    .pipe(Effect.mapError(unavailable));
  return yield* Effect.forEach(unfinished, (shell) =>
    Effect.gen(function* () {
      const tasks = subagents.filter(
        (task) =>
          task.origin === "app_owned" &&
          task.threadId === callerId &&
          task.childThreadId === shell.id &&
          task.completionDelivery?.state !== "disposed",
      );
      if (tasks.length === 0) return false;
      if (tasks.some((task) => task.result === null)) return true;
      const runId = shell.activeRunId ?? shell.latestRunId;
      if (runId === null) return false;
      const { runs } = yield* threads
        .getThreadRecords(shell.id, ["runs"], { runIds: [runId] })
        .pipe(Effect.mapError(unavailable));
      return tasks.some((task) => task.id === runs[0]?.delegatedTaskId);
    }),
  ).pipe(Effect.map((owed) => owed.every(Boolean)));
});

export const waitForAnyThread = Effect.fn("ThreadWaitAny.wait")(function* (
  input: ThreadWaitAnyInput,
) {
  const { scope, threads, caller } = yield* readCaller();
  const seen = yield* parseCursor(input.cursor);
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(1, input.timeoutMs ?? DEFAULT_TIMEOUT_MS));

  const order: Array<ThreadId> = [];
  const local: Array<ThreadId> = [];
  const remote = new Map<EnvironmentId, Array<ThreadId>>();
  for (const { threadId, environmentId } of input.threads) {
    if (order.includes(threadId)) continue;
    order.push(threadId);
    const target = PeerForwarding.remoteTarget(scope, environmentId);
    if (target === undefined) local.push(threadId);
    else remote.set(target, [...(remote.get(target) ?? []), threadId]);
  }
  const forwarding = yield* PeerForwarding.PeerForwarding;
  if (remote.size > 0 && scope.linkedEnvironments === false) {
    return yield* PeerForwarding.linkedEnvironmentsOff;
  }
  // Unknown local threads fail now, not at the timeout.
  if (local.length > 0) yield* readShells(threads, scope, local);

  const groups = [
    ...(local.length === 0 ? [] : [waitLocal(threads, scope, local, seen)]),
    ...[...remote].map(([environmentId, threadIds]) =>
      waitRemote(forwarding, scope, environmentId, threadIds, seen, timeoutMs),
    ),
  ];
  type Woken = {
    readonly ready: ReadonlyArray<ThreadWaitAnyOutcome>;
    readonly delivered: ReadonlyArray<readonly [string, string]>;
  };
  // Any group waking ends the wait; local threads are read again, so every one ready by then
  // comes back. The cursor moves only for outcomes this call returns.
  const collect = Effect.fnUntraced(function* (fromRemote: Woken) {
    const { shells, ready } = yield* evaluateLocal(threads, scope, local, seen);
    return {
      shells,
      ready: [...ready.map(({ token: _token, ...outcome }) => outcome), ...fromRemote.ready],
      delivered: [
        ...ready.map((outcome) => [cursorKey(outcome.threadId), shortHash(outcome.token)] as const),
        ...fromRemote.delivered,
      ],
    };
  });
  const waited = yield* Effect.raceAllFirst(groups).pipe(
    Effect.flatMap(collect),
    Effect.repeat({ while: ({ ready }) => ready.length === 0 }),
    Effect.timeoutOption(Duration.millis(timeoutMs)),
  );
  // A thread that finished right at the deadline is still an outcome, not a timeout.
  const { shells, ready, delivered } = Option.isSome(waited)
    ? waited.value
    : yield* collect({ ready: [], delivered: [] });
  for (const [key, value] of delivered) seen.set(key, value);
  if (ready.length > 0) {
    return {
      ready: ready.toSorted(
        (left, right) => order.indexOf(left.threadId) - order.indexOf(right.threadId),
      ),
      cursor: formatCursor(seen, order),
      timedOut: false,
    } satisfies ThreadWaitAnyResult;
  }
  const next =
    caller !== undefined && remote.size === 0 && (yield* wakesCaller(threads, caller.id, shells));
  return {
    ready: [],
    cursor: formatCursor(seen, order),
    timedOut: true,
    ...(next ? { next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT } : {}),
  } satisfies ThreadWaitAnyResult;
});

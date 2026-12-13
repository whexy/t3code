import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { SuperThreadMapUpdate } from "@t3tools/contracts/superThread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import {
  isCoordinator,
  launchingSuperThread,
  memberSuperThread,
  recordFollowedRun,
  superThreadGroup,
  superThreadLaunchGroup,
} from "../../../superThread/superThreadGroup.ts";
import {
  endPendingLaunch,
  joinLinkedGroup,
  recordPendingLaunch,
  SuperThreadLaunchReplay,
} from "../../../superThread/superThreadLaunches.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  type Caller,
  dispatchFailure,
  newCommandId,
  readCaller,
  unavailable,
} from "../../threadAccess.ts";
import { SuperThreadToolkit } from "./tools.ts";

/**
 * The group a thread `t3_thread_launch` or `create_threads` starts here is created in, so a launch
 * in a super thread's group is a member from its first write.
 */
export const superThreadLaunch = Effect.fn("SuperThreadMcp.superThreadLaunch")(function* (
  context: Pick<Caller, "threads" | "caller">,
) {
  const group = yield* superThreadLaunchGroup(context.threads, context.caller).pipe(
    Effect.mapError(unavailable),
  );
  return group === undefined ? {} : { group };
});

const callerSuperThread = ({ threads, caller }: Caller) =>
  launchingSuperThread(threads, caller).pipe(Effect.mapError(unavailable));

/** Runs as a launch leaves for a linked environment; see `recordPendingLaunch`. */
export const recordPendingForwardedLaunch = Effect.fn(
  "SuperThreadMcp.recordPendingForwardedLaunch",
)(function* <
  P extends {
    readonly environmentId?: EnvironmentId | undefined;
    readonly clientRequestId?: string | undefined;
  },
>({ environmentId, ...input }: P) {
  if (environmentId === undefined) return;
  const context = yield* readCaller();
  const superThread = yield* callerSuperThread(context);
  if (superThread === undefined) return;
  if (input.clientRequestId === undefined && superThread.id === context.caller?.id) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "A super thread's launch in a linked environment needs a clientRequestId, so a restart can find the thread it started.",
    });
  }
  // A super thread a person moved out rejoins first, as for a local launch, so the grouping that
  // runs once the launch returns finds it in its group instead of making it a new one.
  yield* superThreadLaunchGroup(context.threads, context.caller).pipe(Effect.mapError(unavailable));
  // Another thread in the group still joins once the result returns, only without a replay.
  if (input.clientRequestId === undefined) return;
  yield* recordPendingLaunch(context.threads.dispatch, superThread.id, {
    environmentId,
    requestNamespace: context.scope.requestNamespace,
    clientRequestId: input.clientRequestId,
    input: input as Record<string, unknown>,
  }).pipe(Effect.mapError(dispatchFailure));
});

/**
 * A linked environment picks the thread id and makes the thread ungrouped, so once the result
 * returns the thread joins the super thread's group there. A join that cannot reach it keeps the
 * launch pending and replays it until it lands.
 */
export const recordForwardedLaunch = Effect.fn("SuperThreadMcp.recordForwardedLaunch")(function* <
  A extends { readonly threadId: ThreadId; readonly runId: RunId | null },
>(
  input: { readonly clientRequestId?: string | undefined },
  environmentId: EnvironmentId,
  launched: A,
) {
  const context = yield* readCaller();
  const { scope, threads } = context;
  const superThread = yield* callerSuperThread(context);
  if (superThread === undefined) return launched;
  const group = superThreadGroup(superThread);
  const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  if (launched.runId !== null) {
    yield* recordFollowedRun(threads, superThread.id, {
      environmentId,
      threadId: launched.threadId,
      runId: launched.runId,
    });
  }
  const joined =
    Option.isNone(forwarding) || group === undefined
      ? "left"
      : yield* joinLinkedGroup(
          forwarding.value,
          scope,
          environmentId,
          launched.threadId,
          group,
        ).pipe(Effect.orElseSucceed(() => "unreachable" as const));
  if (input.clientRequestId !== undefined) {
    const launch = {
      environmentId,
      requestNamespace: scope.requestNamespace,
      clientRequestId: input.clientRequestId,
    };
    if (joined !== "unreachable") {
      yield* endPendingLaunch(threads.dispatch, superThread.id, launch).pipe(
        Effect.mapError(dispatchFailure),
      );
    } else {
      const replays = yield* Effect.serviceOption(SuperThreadLaunchReplay);
      if (Option.isSome(replays)) {
        const { thread } = yield* threads
          .getThreadRecords(superThread.id, [])
          .pipe(Effect.mapError(dispatchFailure));
        const pending = thread.superThread?.pendingLaunches?.find(
          (entry) =>
            entry.environmentId === launch.environmentId &&
            entry.requestNamespace === launch.requestNamespace &&
            entry.clientRequestId === launch.clientRequestId,
        );
        if (pending !== undefined) yield* replays.value.replay(thread, pending);
      }
    }
  }
  return launched;
});

/** A message a super thread sent to a thread in a linked environment, whose run it follows. */
export const followForwardedSend = Effect.fn("SuperThreadMcp.followForwardedSend")(function* <
  A extends { readonly threadId: ThreadId; readonly runId: RunId },
>(environmentId: EnvironmentId, sent: A) {
  const { threads, caller } = yield* readCaller();
  if (caller !== undefined && isCoordinator(caller)) {
    yield* recordFollowedRun(threads, caller.id, {
      environmentId,
      threadId: sent.threadId,
      runId: sent.runId,
    });
  }
  return sent;
});

/** A node links threads of this group; one in a linked environment is taken as given. */
const strangerOnMap = Effect.fnUntraced(function* (
  { scope, threads, caller }: Caller,
  update: SuperThreadMapUpdate,
) {
  for (const node of update.upsertNodes ?? []) {
    for (const linked of node.threads ?? []) {
      if (linked.environmentId !== scope.environmentId) continue;
      const shell = yield* threads
        .getThreadShell(linked.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell == null || caller === undefined || memberSuperThread(shell) !== caller.id) {
        return `Node "${node.id}" links thread ${linked.threadId}, which is not in this super thread's group.`;
      }
    }
  }
  return undefined;
});

const notSuperThread = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Only a super thread has a task map.",
  });

export const layer = McpToolAccess.toLayer(SuperThreadToolkit, {
  super_thread_map_update: McpToolAccess.actsAsCaller((update) =>
    Effect.gen(function* () {
      const context = yield* readCaller();
      const { caller, threads } = context;
      if (caller === undefined || !isCoordinator(caller)) return yield* notSuperThread();
      const stranger = yield* strangerOnMap(context, update);
      if (stranger !== undefined) {
        return yield* new OrchestratorMcpFailure({ code: "invalid_request", message: stranger });
      }
      const result = yield* threads
        .dispatch({
          type: "super_thread.map.update",
          commandId: yield* newCommandId(),
          threadId: caller.id,
          update,
        })
        .pipe(Effect.mapError(dispatchFailure));
      const map = result.storedEvents.flatMap(({ event }) =>
        event.type === "thread.tags-updated" && event.payload.superThread?.map
          ? [event.payload.superThread.map]
          : [],
      )[0];
      return {
        revision: map?.revision ?? 0,
        nodeCount: map?.nodes.length ?? 0,
        edgeCount: map?.edges.length ?? 0,
      };
    }),
  ),
  super_thread_map_read: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { caller, threads } = yield* readCaller();
      if (caller === undefined || !isCoordinator(caller)) return yield* notSuperThread();
      // The caller is a shell, which leaves the map out.
      const { thread } = yield* threads
        .getThreadRecords(caller.id, [])
        .pipe(Effect.mapError(dispatchFailure));
      return { map: thread.superThread?.map ?? null };
    }),
  ),
  super_thread_alarm: McpToolAccess.actsAsCaller((alarm) =>
    Effect.gen(function* () {
      const { caller, threads } = yield* readCaller();
      if (caller === undefined || !isCoordinator(caller)) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only a super thread has an alarm.",
        });
      }
      const result = yield* threads
        .dispatch({
          type: "super_thread.alarm.set",
          commandId: yield* newCommandId(),
          threadId: caller.id,
          alarm,
        })
        .pipe(Effect.mapError(dispatchFailure));
      const set = result.storedEvents.flatMap(({ event }) =>
        event.type === "thread.tags-updated" && event.payload.superThread?.alarm
          ? [event.payload.superThread.alarm]
          : [],
      )[0];
      return { alarm: set ?? null };
    }),
  ),
});

import {
  type EnvironmentId,
  OrchestratorMcpFailure,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { recordPendingLaunch } from "../../../superThread/superThreadLaunches.ts";
import {
  callerSuperThread,
  linkedSenderSuperThread,
  recordFollowedRun,
  recordLaunchedMember,
} from "../../../superThread/superThreadMembers.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  type Caller,
  dispatchFailure,
  newCommandId,
  readCaller,
  unavailable,
} from "../../threadAccess.ts";
import { SuperThreadToolkit } from "./tools.ts";

/** The super thread here whose group the caller's launches join; see `callerSuperThread`. */
const launchingSuperThread = ({ scope, threads, caller }: Caller) =>
  callerSuperThread(threads, scope.environmentId, caller).pipe(Effect.mapError(unavailable));

/**
 * Records a thread `t3_thread_launch` is about to start here, before the launch dispatches, and
 * returns the super thread to stamp on it. `delegated` marks a linked environment's subagent.
 */
export const recordLocalLaunch = Effect.fn("SuperThreadMcp.recordLocalLaunch")(function* (
  context: Caller,
  threadId: ThreadId,
  delegated: boolean,
) {
  if (context.caller === undefined) return linkedSenderSuperThread(context.scope.client, delegated);
  const superThreadId = yield* launchingSuperThread(context);
  if (superThreadId === undefined) return undefined;
  const { environmentId } = context.scope;
  yield* recordLaunchedMember(context.threads, superThreadId, { environmentId, threadId }).pipe(
    Effect.mapError(dispatchFailure),
  );
  return { environmentId, threadId: superThreadId };
});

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
  const superThreadId = yield* launchingSuperThread(context);
  if (superThreadId === undefined) return;
  if (input.clientRequestId === undefined) {
    // Another thread in the group still joins once the result returns, only without a replay.
    if (superThreadId !== context.caller?.id) return;
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "A super thread's launch in a linked environment needs a clientRequestId, so a restart can find the thread it started.",
    });
  }
  yield* recordPendingLaunch(context.threads.dispatch, superThreadId, {
    environmentId,
    requestNamespace: context.scope.requestNamespace,
    clientRequestId: input.clientRequestId,
    input: input as Record<string, unknown>,
  }).pipe(Effect.mapError(dispatchFailure));
});

/** A linked environment picks the thread id, so its launch is recorded once the result returns. */
export const recordForwardedLaunch = Effect.fn("SuperThreadMcp.recordForwardedLaunch")(function* <
  A extends { readonly threadId: ThreadId; readonly runId: RunId | null },
>(
  input: { readonly clientRequestId?: string | undefined },
  environmentId: EnvironmentId,
  launched: A,
) {
  const context = yield* readCaller();
  const { scope, threads } = context;
  const superThreadId = yield* launchingSuperThread(context);
  const launch =
    input.clientRequestId === undefined
      ? undefined
      : {
          environmentId,
          requestNamespace: scope.requestNamespace,
          clientRequestId: input.clientRequestId,
        };
  yield* recordLaunchedMember(
    threads,
    superThreadId,
    { environmentId, threadId: launched.threadId },
    launch,
  ).pipe(Effect.mapError(dispatchFailure));
  if (superThreadId !== undefined && launched.runId !== null) {
    yield* recordFollowedRun(threads, superThreadId, {
      environmentId,
      threadId: launched.threadId,
      runId: launched.runId,
    });
  }
  return launched;
});

/** A message a super thread sent to its member in a linked environment, whose run it follows. */
export const followForwardedSend = Effect.fn("SuperThreadMcp.followForwardedSend")(function* <
  A extends { readonly threadId: ThreadId; readonly runId: RunId },
>(environmentId: EnvironmentId, sent: A) {
  const { threads, caller } = yield* readCaller();
  // Only a member's run is followed; a send to any other thread records nothing.
  if (
    caller?.superThread?.members.some(
      (member) => member.environmentId === environmentId && member.threadId === sent.threadId,
    ) === true
  ) {
    yield* recordFollowedRun(threads, caller.id, {
      environmentId,
      threadId: sent.threadId,
      runId: sent.runId,
    });
  }
  return sent;
});

const notSuperThread = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Only a super thread has a task map.",
  });

export const layer = McpToolAccess.toLayer(SuperThreadToolkit, {
  super_thread_map_update: McpToolAccess.actsAsCaller((update) =>
    Effect.gen(function* () {
      const { caller, threads } = yield* readCaller();
      if (caller?.superThread === undefined) return yield* notSuperThread();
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
      if (caller?.superThread === undefined) return yield* notSuperThread();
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
      if (caller?.superThread === undefined) {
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

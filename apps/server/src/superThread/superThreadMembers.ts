import {
  CommandId,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type SuperThreadLaunchKey,
  type SuperThreadMember,
  type SuperThreadMemberRun,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

type GroupThread = Pick<
  OrchestrationV2ThreadShell,
  "id" | "lineage" | "superThread" | "superThreadMemberOf" | "deletedAt"
>;

/**
 * The super thread here whose group a launch by `caller` joins: the caller itself, the super
 * thread it is a member of, or that of its nearest subagent ancestor that is either. A group is
 * written only on the super thread's own server, so a member of one elsewhere joins nothing.
 */
export const callerSuperThread = Effect.fn("SuperThread.callerSuperThread")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">,
  here: EnvironmentId,
  caller: GroupThread | undefined,
) {
  let thread: GroupThread | null | undefined = caller;
  while (thread != null && thread.deletedAt === null) {
    if (thread.superThread !== undefined) return thread.id;
    const memberOf = thread.superThreadMemberOf;
    if (memberOf !== undefined) {
      if (memberOf.environmentId !== here) return undefined;
      thread = yield* threads.getThreadShell(memberOf.threadId);
      return thread?.superThread !== undefined && thread.deletedAt === null ? thread.id : undefined;
    }
    if (thread.lineage.relationshipToParent !== "subagent") return undefined;
    if (thread.lineage.parentThreadId === null) return undefined;
    thread = yield* threads.getThreadShell(thread.lineage.parentThreadId);
  }
  return undefined;
});

/**
 * The super thread a thread launched here for a linked environment joins: the sender's, which
 * that environment resolved and recorded. A delegated task is the sender's subagent, not a member.
 */
export const linkedSenderSuperThread = (
  client: McpInvocationContext.McpInvocationScope["client"],
  delegated: boolean,
): SuperThreadMember | undefined => {
  const sender = client?.senderThread;
  if (delegated || sender === undefined || client?.senderSuperThread === undefined)
    return undefined;
  return { environmentId: sender.environmentId, threadId: client.senderSuperThread };
};

/**
 * Adds a launched thread to the group of `superThreadId`, from `callerSuperThread`. The command id
 * names the pair, so a retried launch replays the record. `launch` is the pending linked launch the
 * record answers, which it ends.
 */
export const recordLaunchedMember = Effect.fn("SuperThread.recordLaunchedMember")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "dispatch">,
  superThreadId: ThreadId | undefined,
  member: SuperThreadMember,
  launch?: SuperThreadLaunchKey,
) {
  if (superThreadId === undefined) return;
  yield* threads.dispatch({
    type: "super_thread.member.record",
    commandId: CommandId.make(
      `super-thread:member:${superThreadId}:${member.environmentId}:${member.threadId}`,
    ),
    threadId: superThreadId,
    member,
    ...(launch === undefined ? {} : { launch }),
  });
});

/**
 * Writes down a run a super thread started on its member in a linked environment, so the server
 * follows it there and its end wakes the super thread. Best effort: the launch or send already
 * happened, and without the record only its wake is missing.
 */
export const recordFollowedRun = Effect.fn("SuperThread.recordFollowedRun")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "dispatch">,
  superThreadId: ThreadId,
  run: SuperThreadMemberRun,
) {
  yield* threads
    .dispatch({
      type: "super_thread.member.follow",
      commandId: CommandId.make(
        `super-thread:follow:${superThreadId}:${run.environmentId}:${run.threadId}:${run.runId}`,
      ),
      threadId: superThreadId,
      run,
    })
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("recording a super thread member run failed", { run, cause }),
      ),
    );
});

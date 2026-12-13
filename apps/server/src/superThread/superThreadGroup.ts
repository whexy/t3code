// oxlint-disable effecttsgo/node-builtin-import -- randomUUID only makes a rejoin's command id unique; nothing replays it
import * as NodeCrypto from "node:crypto";

import {
  CommandId,
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
  type SuperThreadMemberRun,
  superThreadGroupId,
  superThreadIdOfGroup,
  type ThreadGroup,
  type ThreadId,
} from "@t3tools/contracts";
import { isSuperThreadCoordinator } from "@t3tools/shared/superThreadAwareness";
import * as Effect from "effect/Effect";

import { newGroupFor } from "../orchestration-v2/threadGroups.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

type Threads = ThreadManagement.ThreadManagementService["Service"];

type LaunchingThread = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "title"
  | "lineage"
  | "group"
  | "superThread"
  | "deletedAt"
  | "delegatedFrom"
  | "workflowRun"
>;

export const isCoordinator = isSuperThreadCoordinator;

/**
 * The super thread whose group `thread` is in, unless it is that super thread itself. A subagent
 * copies its parent's group, so only a listed thread is a member.
 */
export const memberSuperThread = (
  thread: Pick<OrchestrationV2ThreadShell, "id" | "group" | "lineage">,
): ThreadId | undefined => {
  if (!isListedThreadLineage(thread.lineage)) return undefined;
  const superThreadId = superThreadIdOfGroup(thread.group?.id);
  return superThreadId === thread.id ? undefined : superThreadId;
};

/** A super thread's own group, keeping a name a person gave it. */
export const superThreadGroup = (thread: LaunchingThread): ThreadGroup | undefined => {
  const id = superThreadGroupId(thread.id);
  if (id === undefined) return undefined;
  if (thread.group?.id === id) return thread.group;
  return { id, name: newGroupFor(thread)?.name ?? thread.title.slice(0, 80) };
};

/** The listed thread a launch belongs to: the caller, or the nearest one above its subagents. */
const launchingThread = Effect.fnUntraced(function* (
  threads: Pick<Threads, "getThreadShell">,
  caller: LaunchingThread | undefined,
) {
  let thread: LaunchingThread | null | undefined = caller;
  while (thread != null && thread.deletedAt === null) {
    if (isListedThreadLineage(thread.lineage)) return thread;
    if (thread.lineage.relationshipToParent !== "subagent") return undefined;
    if (thread.lineage.parentThreadId === null) return undefined;
    thread = yield* threads.getThreadShell(thread.lineage.parentThreadId);
  }
  return undefined;
});

/**
 * The group a launch by `caller` creates its thread in, so the thread is a member from its first
 * write: the super thread's group when the launch belongs to a super thread or one of its members.
 * A super thread a person moved out of its group rejoins it first.
 */
export const superThreadLaunchGroup = Effect.fn("SuperThread.launchGroup")(function* (
  threads: Pick<Threads, "getThreadShell" | "dispatch">,
  caller: LaunchingThread | undefined,
) {
  const owner = yield* launchingThread(threads, caller);
  if (owner === undefined) return undefined;
  if (!isCoordinator(owner)) {
    return superThreadIdOfGroup(owner.group?.id) === undefined
      ? undefined
      : (owner.group ?? undefined);
  }
  const group = superThreadGroup(owner);
  if (group !== undefined && owner.group?.id !== group.id) {
    // Refused while Thread groups is off or once the person moved it again; the launch goes on.
    yield* threads
      .dispatch({
        type: "thread.group.set",
        commandId: CommandId.make(`super-thread:rejoin:${owner.id}:${NodeCrypto.randomUUID()}`),
        threadId: owner.id,
        group,
        expectedGroup: owner.group ?? null,
      })
      .pipe(Effect.ignore);
  }
  return group;
});

/** The super thread on this server whose group a launch by `caller` joins, if any. */
export const launchingSuperThread = Effect.fn("SuperThread.launchingSuperThread")(function* (
  threads: Pick<Threads, "getThreadShell">,
  caller: LaunchingThread | undefined,
) {
  const owner = yield* launchingThread(threads, caller);
  if (owner === undefined) return undefined;
  if (isCoordinator(owner)) return owner;
  const superThreadId = memberSuperThread(owner);
  if (superThreadId === undefined) return undefined;
  const superThread = yield* threads
    .getThreadShell(superThreadId)
    .pipe(Effect.orElseSucceed(() => null));
  return superThread !== null && superThread.deletedAt === null && isCoordinator(superThread)
    ? superThread
    : undefined;
});

/**
 * Writes down a run a super thread started on a thread in a linked environment, so the server
 * follows it there and its end wakes the super thread. Best effort: the launch or send already
 * happened, and without the record only its wake is missing.
 */
export const recordFollowedRun = Effect.fn("SuperThread.recordFollowedRun")(function* (
  threads: Pick<Threads, "dispatch">,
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

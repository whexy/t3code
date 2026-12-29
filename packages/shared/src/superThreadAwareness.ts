import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { type SuperThreadFollowedRun, superThreadIdOfGroup } from "@t3tools/contracts/superThread";

import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
  monitorHoldsWakeCompletion,
} from "./orchestrationV2PendingBackgroundWork.ts";

/** A subagent can carry a copy of its parent's state, so only a listed thread is a super thread. */
export const isSuperThreadCoordinator = (
  thread: Pick<OrchestrationV2ThreadShell, "superThread" | "lineage">,
): boolean => thread.superThread !== undefined && isListedThreadLineage(thread.lineage);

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

/**
 * A member reports to its super thread, which is woken for each of its outcomes, so a member
 * never alerts the user itself: the user did not brief it and has nothing to check on it.
 */
export const isSuperThreadMember = (
  thread: Pick<OrchestrationV2ThreadShell, "id" | "group" | "lineage">,
): boolean => memberSuperThread(thread) !== undefined;

export type SuperThreadMemberActivity = Pick<
  OrchestrationV2ThreadShell,
  | "activityRunStatus"
  | "status"
  | "pendingRuntimeRequest"
  | "pendingBackgroundTasks"
  | "latestRunBackgroundWake"
>;

/**
 * A super thread's completion while members work only pauses its task: their outcomes wake it.
 * A member works through background work that holds its own completion, as in its awareness; one
 * waiting on the user ends the hold. `following`: the runs it follows in linked environments.
 */
export function superThreadMembersHoldCompletion(
  members: Iterable<SuperThreadMemberActivity>,
  following: ReadonlyArray<Pick<SuperThreadFollowedRun, "waiting">> = [],
): boolean {
  if (following.some((run) => run.waiting === true)) return false;
  let working = following.length > 0;
  for (const member of members) {
    const request = member.pendingRuntimeRequest;
    if (request != null && request.kind !== "auth_refresh") return false;
    if (backgroundWorkNeedsUserAction(member.pendingBackgroundTasks ?? [])) return false;
    switch (member.activityRunStatus ?? member.status) {
      case "queued":
      case "preparing":
      case "starting":
      case "running":
      case "waiting":
        working = true;
        break;
      case "completed":
        if (
          backgroundWorkHoldsCompletion(member.pendingBackgroundTasks ?? []) ||
          monitorHoldsWakeCompletion(member)
        ) {
          working = true;
        }
    }
  }
  return working;
}

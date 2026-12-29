import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";

import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";

/**
 * When each super thread's members let go of its completion. Phones stay silent about a completion
 * older than two minutes, and members can work for hours after the super thread's own turn ended.
 */
export function makeSuperThreadReleases() {
  // Null while members hold the completion.
  const releasedAt = new Map<ThreadId, string | null>();
  return {
    held: (): ReadonlyArray<ThreadId> =>
      [...releasedAt].flatMap(([threadId, at]) => (at === null ? [threadId] : [])),
    /** The release time of `thread`'s completion, the same one each time until it runs again. */
    observe: (
      threadId: ThreadId,
      thread: Pick<AgentAwarenessThread, "activityRunStatus" | "status"> | null,
      membersHold: boolean,
      now: string,
    ): string | null => {
      if (thread === null || (thread.activityRunStatus ?? thread.status) !== "completed") {
        releasedAt.delete(threadId);
        return null;
      }
      if (membersHold) releasedAt.set(threadId, null);
      else if (releasedAt.get(threadId) === null) releasedAt.set(threadId, now);
      return releasedAt.get(threadId) ?? null;
    },
  };
}

/** A completion that members held counts from its release, not from the end of the last turn. */
export const completedAtRelease = <
  State extends Pick<RelayAgentActivityState, "phase" | "updatedAt">,
>(
  state: State | null,
  releasedAt: string | null,
): State | null =>
  state?.phase === "completed" && releasedAt !== null && releasedAt > state.updatedAt
    ? { ...state, updatedAt: releasedAt }
    : state;

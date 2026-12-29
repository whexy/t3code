import type { PullRequestSummary } from "@t3tools/contracts/pullRequest";
import type { PullRequestSeenChecks } from "@t3tools/contracts/threadPullRequest";

export interface PullRequestWatchStart {
  readonly changed?: boolean;
  readonly next?: string;
}

// A watch only wakes on what happens after it, so whatever the PR shows at the call must be told
// here or the agent waits for a wake that never comes. The MCP handler words passing.
const NEXT = {
  failing:
    "Checks on this pull request already failed. T3 Code does not wake you for checks that finished before the watch started, so act on them now as your task requires. After you push a fix, the watch wakes you on its checks.",
  none: "No checks have run on this pull request's head. If none are configured to run on this change, do not wait for them: check readiness and act now. If you expect some, end your turn. T3 Code wakes you when they finish, or in several minutes if none show up.",
  conflicting: "The branch conflicts with its base. No wake comes for that, so resolve it now.",
  unknown:
    "T3 Code could not read this pull request's checks. If they already finished, no wake comes for them, so check them yourself before you end your turn.",
};

/** `summary` is null when the read failed, and its `checksState` when no check ran. */
export const pullRequestWatchStartResult = (
  summary: Pick<PullRequestSummary, "checksState" | "mergeability"> | null,
  seen?: PullRequestSeenChecks,
): PullRequestWatchStart => {
  if (summary === null) return { next: NEXT.unknown };
  const { checksState, mergeability } = summary;
  const now = checksState === null ? "none" : checksState;
  const next = [
    ...(now === "none" || (now === "failing" && seen !== "failing") ? [NEXT[now]] : []),
    ...(mergeability === "conflicting" ? [NEXT.conflicting] : []),
  ].join(" ");
  return {
    ...(seen !== undefined && now !== undefined && { changed: now !== seen }),
    ...(next !== "" && { next }),
  };
};

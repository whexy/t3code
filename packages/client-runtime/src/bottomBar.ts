import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

export type BottomBarLane = "left" | "right" | "hidden";
export type BottomBarLayout = Readonly<Record<BottomBarLane, readonly string[]>>;

const LIMIT_PREFIX = "limit:";
const bottomBarLimitItem = (poolId: string) => `${LIMIT_PREFIX}${poolId}`;
/** The limit pool that an item shows, or null for the other items. */
export const bottomBarPoolId = (item: string): string | null =>
  item.startsWith(LIMIT_PREFIX) ? item.slice(LIMIT_PREFIX.length) : null;

const DEFAULT_LAYOUT: BottomBarLayout = {
  left: [bottomBarLimitItem("claude"), bottomBarLimitItem("codex")],
  right: ["speed", "usage"],
  hidden: [],
};

/** Every item once. One without a saved place takes its default one; a newly found limit is hidden. */
export function resolveBottomBarLayout(
  stored: Readonly<Record<string, readonly string[]>>,
  poolIds: readonly string[] = [],
): BottomBarLayout {
  const placed = new Set<string>();
  const take = (items: readonly string[]) =>
    items.filter((item) => {
      const known = item === "speed" || item === "usage" || bottomBarPoolId(item) !== null;
      if (!known || placed.has(item)) return false;
      placed.add(item);
      return true;
    });
  const saved = {
    left: take(stored.left ?? []),
    right: take(stored.right ?? []),
    hidden: take(stored.hidden ?? []),
  };
  return {
    left: [...saved.left, ...take(DEFAULT_LAYOUT.left)],
    right: [...saved.right, ...take(DEFAULT_LAYOUT.right)],
    hidden: [...saved.hidden, ...take(poolIds.map(bottomBarLimitItem))],
  };
}

/** Puts an item before another one of the lane, or at the end when `before` is null. */
export function moveBottomBarItem(
  layout: BottomBarLayout,
  item: string,
  lane: BottomBarLane,
  before: string | null,
): BottomBarLayout {
  if (item === before) return layout;
  const without = (items: readonly string[]) => items.filter((candidate) => candidate !== item);
  const next = {
    left: without(layout.left),
    right: without(layout.right),
    hidden: without(layout.hidden),
  };
  const index = before === null ? -1 : next[lane].indexOf(before);
  next[lane].splice(index === -1 ? next[lane].length : index, 0, item);
  return next;
}

export interface TurnSpeed {
  readonly tokensPerSecond: number;
  readonly outputTokens: number;
  readonly modelTimeMs: number;
  /** Tools, approvals and other waits. */
  readonly waitMs: number;
}

/** The speed of the latest finished turn that has a complete measurement. */
export function latestTurnSpeed(
  turns: readonly Pick<
    OrchestrationV2ProviderTurn,
    "runAttemptId" | "startedAt" | "completedAt" | "turnTokenUsage"
  >[],
): TurnSpeed | null {
  let latest: TurnSpeed | null = null;
  let latestEnd = -Infinity;
  for (const { runAttemptId, startedAt, completedAt, turnTokenUsage: usage } of turns) {
    // A turn without an attempt belongs to a subagent.
    if (runAttemptId === null || startedAt === null || completedAt === null) continue;
    if (usage?.usageStatus !== "complete" || usage.localCommand || !usage.modelTimeMs) continue;
    const end = DateTime.toEpochMillis(completedAt);
    if (usage.outputTokens === 0 || end < latestEnd) continue;
    latestEnd = end;
    latest = {
      tokensPerSecond: (usage.outputTokens * 1000) / usage.modelTimeMs,
      outputTokens: usage.outputTokens,
      modelTimeMs: usage.modelTimeMs,
      waitMs: Math.max(0, end - DateTime.toEpochMillis(startedAt) - usage.modelTimeMs),
    };
  }
  return latest;
}

const sameItems = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

export function isDefaultBottomBar(settings: {
  readonly bottomBarLayout: Readonly<Record<string, readonly string[]>>;
  readonly bottomBarFilled: boolean;
}): boolean {
  const { left, right } = resolveBottomBarLayout(settings.bottomBarLayout);
  return (
    !settings.bottomBarFilled &&
    sameItems(left, DEFAULT_LAYOUT.left) &&
    sameItems(right, DEFAULT_LAYOUT.right)
  );
}

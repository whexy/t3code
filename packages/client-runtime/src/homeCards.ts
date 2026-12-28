import type {
  HomeCardsSettings,
  HomeCardsSnapshot,
  HomeLimitPool,
  HomeLimits,
  HomeUsage,
} from "@t3tools/contracts/homeCards";
import type { UsageProviderKind } from "@t3tools/contracts/usage";

/** The primary environment if it has a source, else the first connected one that has. */
export function chooseHomeCardsEnvironment<Id extends string>(
  primaryId: Id | null,
  environments: Iterable<{
    readonly environmentId: Id;
    readonly connected: boolean;
    readonly settings: HomeCardsSettings | null;
  }>,
): Id | null {
  let first: Id | null = null;
  for (const { environmentId, connected, settings } of environments) {
    if (settings === null || settings.quotaUrl === "") continue;
    if (environmentId === primaryId) return environmentId;
    if (connected) first ??= environmentId;
  }
  return first;
}

export interface HomeCardsPlan {
  readonly limits: readonly string[];
  readonly usage: boolean;
}

/** The cards to show, known from the settings alone so that loading holds their place. */
export function planHomeCards(settings: HomeCardsSettings): HomeCardsPlan | null {
  const { quotaUrl, limits, usage } = settings;
  return quotaUrl !== "" && (limits.length > 0 || usage) ? { limits, usage } : null;
}

type Section = NonNullable<HomeCardsSnapshot[keyof HomeCardsSnapshot]>;

export type HomeSectionView<Data> =
  | { readonly state: "loading" }
  | { readonly state: "failed" }
  /** `staleSince` is when a source that now fails last answered. */
  | { readonly state: "ready"; readonly data: Data; readonly staleSince: number | null };

/** A section is also null right after its address is set, until the next read. */
export function homeSectionView<S extends Section>(
  section: S | null | undefined,
): HomeSectionView<NonNullable<S["data"]>> {
  if (section == null) return { state: "loading" };
  if (section.data === null) return { state: section.failed ? "failed" : "loading" };
  return {
    state: "ready",
    data: section.data as NonNullable<S["data"]>,
    staleSince: section.failed ? section.readAt : null,
  };
}

const QUOTA_PROVIDER_KINDS: Readonly<Record<string, UsageProviderKind>> = {
  claude: "claude",
  codex: "codex",
  xai: "grok",
  "opencode-go": "opencode",
  meta: "muse",
};

const FAMILY_PROVIDER_KINDS: Readonly<Record<string, UsageProviderKind>> = {
  claude: "claude",
  gpt: "codex",
  grok: "grok",
  gemini: "antigravity",
};

export const homeLimitProviderKind = (poolId: string): UsageProviderKind | null =>
  QUOTA_PROVIDER_KINDS[poolId] ?? null;

export const homeUsageFamilyKind = (label: string): UsageProviderKind | null =>
  FAMILY_PROVIDER_KINDS[label.toLowerCase()] ?? null;

const fractionOf = (pool: HomeLimitPool, amount: number) =>
  Math.min(1, Math.max(0, amount / pool.capacity));

/** An amount in the pool as a whole percentage of its capacity. */
export const homeLimitPercent = (pool: HomeLimitPool, amount: number | null): number | null =>
  amount === null || pool.capacity <= 0 ? null : Math.round(fractionOf(pool, amount) * 100);

export type HomeLimitVerdict =
  | { readonly kind: "unknown" }
  | { readonly kind: "empty" }
  | { readonly kind: "runsOut"; readonly at: number }
  | { readonly kind: "lastsUntilReset" }
  /** Nothing resets, and the projection never runs dry. */
  | { readonly kind: "lasts" };

/** Running dry only matters before the next reset; a later `emptyAt` still lasts until it. */
export function homeLimitVerdict(pool: HomeLimitPool, now: number): HomeLimitVerdict {
  if (pool.remaining === null) return { kind: "unknown" };
  if (pool.remaining <= 0) return { kind: "empty" };
  if (pool.emptyAt !== null && (pool.nextReset === null || pool.emptyAt < pool.nextReset.at)) {
    return pool.emptyAt <= now ? { kind: "empty" } : { kind: "runsOut", at: pool.emptyAt };
  }
  if (pool.projected.length === 0) return { kind: "unknown" };
  return { kind: pool.nextReset === null ? "lasts" : "lastsUntilReset" };
}

const URGENT_MS = 24 * 60 * 60_000;

/**
 * Whether running out deserves a warning color. Right after a reset a short burst of work projects
 * an early end days ahead, and a warning that is usually wrong stops being read.
 */
export const homeLimitIsUrgent = (verdict: HomeLimitVerdict, now: number): boolean =>
  verdict.kind === "empty" || (verdict.kind === "runsOut" && verdict.at - now <= URGENT_MS);

/** A chart position: `x` runs from the start to the end, `y` from the bottom to the top. */
export interface HomeChartPoint {
  readonly x: number;
  readonly y: number;
}

export interface HomeLimitChart {
  /** One line per unbroken stretch of readings. */
  readonly recorded: readonly (readonly HomeChartPoint[])[];
  readonly projected: readonly HomeChartPoint[];
  readonly nowX: number;
}

export function homeLimitChart(limits: HomeLimits, pool: HomeLimitPool): HomeLimitChart {
  const span = Math.max(1, limits.until - limits.from);
  const toX = (at: number) => (at - limits.from) / span;
  const nowX = toX(limits.now);
  if (pool.capacity <= 0) return { recorded: [], projected: [], nowX };

  const recorded: HomeChartPoint[][] = [];
  let line: HomeChartPoint[] = [];
  pool.recorded.forEach((point, index) => {
    if (point.remaining === null) return;
    const next = pool.recorded[index + 1];
    const y = fractionOf(pool, point.remaining);
    const start = toX(point.at);
    line.push({ x: start, y }, { x: next ? toX(next.at) : Math.max(start, nowX), y });
    if (!next || next.remaining === null) {
      recorded.push(line);
      line = [];
    }
  });
  return {
    recorded,
    projected: pool.projected.map((point) => ({
      x: toX(point.at),
      y: fractionOf(pool, point.remaining),
    })),
    nowX,
  };
}

/** What the limit chart shows at `at`, or null in a gap. */
export function homeLimitReading(
  limits: HomeLimits,
  pool: HomeLimitPool,
  at: number,
): { readonly remaining: number; readonly projected: boolean } | null {
  if (at <= limits.now) {
    const remaining = pool.recorded.findLast((point) => point.at <= at)?.remaining ?? null;
    return remaining === null ? null : { remaining, projected: false };
  }
  // At a reset, the later of the two points at that instant counts.
  const index = pool.projected.findLastIndex((point) => point.at <= at);
  const before = pool.projected[index];
  const after = pool.projected[index + 1];
  if (!before) return null;
  if (!after) return before.at === at ? { remaining: before.remaining, projected: true } : null;
  const share = (at - before.at) / (after.at - before.at);
  return {
    remaining: before.remaining + share * (after.remaining - before.remaining),
    projected: true,
  };
}

export interface HomeUsageSeries {
  /** Null for the families beyond the largest, added up. */
  readonly label: string | null;
  readonly tokens: readonly number[];
  readonly points: readonly HomeChartPoint[];
}

const MAX_USAGE_SERIES = 5;

/** The smallest round number at or above `value` whose half is round too. */
function roundPeak(value: number): number {
  if (value <= 0) return 0;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 4, 6, 8, 10].find((candidate) => value <= candidate * magnitude) ?? 10;
  return step * magnitude;
}

export function homeUsageChart(usage: HomeUsage): {
  readonly peak: number;
  readonly series: readonly HomeUsageSeries[];
} {
  const used = usage.families.filter((family) => family.tokens.some((tokens) => tokens > 0));
  // One family too many keeps its own name: "Other" would save no line.
  const kept = used.length > MAX_USAGE_SERIES ? used.slice(0, MAX_USAGE_SERIES - 1) : used;
  const rest = used.slice(kept.length);
  const rows: { label: string | null; tokens: readonly number[] }[] = [
    ...kept,
    ...(rest.length === 0
      ? []
      : [
          {
            label: null,
            tokens: usage.days.map((_, day) =>
              rest.reduce((sum, family) => sum + (family.tokens[day] ?? 0), 0),
            ),
          },
        ]),
  ];
  const peak = roundPeak(Math.max(0, ...rows.flatMap((row) => row.tokens)));
  const lastDay = Math.max(1, usage.days.length - 1);
  return {
    peak,
    series: rows.map(({ label, tokens }) => ({
      label,
      tokens,
      points: usage.days.map((_, day) => ({
        x: day / lastDay,
        y: peak === 0 ? 0 : (tokens[day] ?? 0) / peak,
      })),
    })),
  };
}

export interface HomeCardOption {
  readonly id: string;
  readonly label: string;
  /** False for a chosen id that the source no longer reports. */
  readonly found: boolean;
}

/** What a settings picker lists: chosen ids that are gone first, so they can be removed. */
export function homeCardOptions(
  chosen: readonly string[],
  discovered: readonly Pick<HomeCardOption, "id" | "label">[],
): readonly HomeCardOption[] {
  const known = new Set(discovered.map(({ id }) => id));
  return [
    ...chosen.filter((id) => !known.has(id)).map((id) => ({ id, label: id, found: false })),
    ...discovered.map(({ id, label }) => ({ id, label, found: true })),
  ];
}

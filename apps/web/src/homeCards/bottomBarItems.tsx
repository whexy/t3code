import { useAtomValue } from "@effect/atom-react";
import {
  type BottomBarLayout,
  bottomBarPoolId,
  resolveBottomBarLayout,
  type TurnSpeed,
} from "@t3tools/client-runtime/bottom-bar";
import {
  homeLimitIsUrgent,
  homeLimitPercent,
  homeLimitVerdict,
  homeSectionView,
  type HomeSectionView,
} from "@t3tools/client-runtime/home-cards";
import type { HomeLimits, HomeUsage } from "@t3tools/contracts/homeCards";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useGT, useLocale } from "gt-react";
import { ChartNoAxesColumnIcon, GaugeIcon, ZapIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { useNowMinute } from "../hooks/useNowMinute";
import { useClientSettings } from "../hooks/useSettings";
import { limitProvider } from "./homeCardPresentation";
import {
  homeCardsEnvironmentIdAtom,
  useHomeCardsQuery,
  useHomeCardsSettings,
} from "./homeCardsState";

export interface BottomBarReadings {
  readonly layout: BottomBarLayout;
  /** Whether an AI Quota address is set. Without one there are no limits and no usage. */
  readonly hasQuota: boolean;
  readonly limits: HomeSectionView<HomeLimits>;
  readonly usage: HomeSectionView<HomeUsage>;
  readonly speed: TurnSpeed | null;
  readonly now: number;
}

export function useBottomBarReadings(speed: TurnSpeed | null): BottomBarReadings {
  const environmentId = useAtomValue(homeCardsEnvironmentIdAtom);
  const hasQuota = Boolean(useHomeCardsSettings(environmentId)?.quotaUrl);
  const stored = useClientSettings((settings) => settings.bottomBarLayout);
  const { data } = useHomeCardsQuery(hasQuota ? environmentId : null);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const limits = homeSectionView(data?.limits);
  const pools = limits.state === "ready" ? limits.data.pools : [];
  return {
    layout: resolveBottomBarLayout(
      stored,
      pools.map(({ id }) => id),
    ),
    hasQuota,
    limits,
    usage: homeSectionView(data?.usage),
    speed,
    now,
  };
}

const poolOf = ({ limits }: BottomBarReadings, id: string) =>
  limits.state === "ready" ? limits.data.pools.find((pool) => pool.id === id) : undefined;

export function useBottomBarItemName() {
  const gt = useGT();
  return (item: string, readings: BottomBarReadings): string => {
    const poolId = bottomBarPoolId(item);
    if (poolId !== null) {
      return limitProvider(poolId)?.label ?? poolOf(readings, poolId)?.label ?? poolId;
    }
    return item === "speed"
      ? gt({ context: "how fast a model writes" })`Speed`
      : gt({ context: "tokens used" })`Usage`;
  };
}

function useSpeedFormat() {
  const locale = useLocale();
  return (tokensPerSecond: number) =>
    tokensPerSecond.toLocaleString(locale, {
      maximumFractionDigits: tokensPerSecond < 10 ? 1 : 0,
    });
}

export function useSpeedText() {
  const gt = useGT();
  const format = useSpeedFormat();
  return (tokensPerSecond: number) => gt`${{ speed: format(tokensPerSecond) }} tok/s`;
}

/** The full sentence for an item, for hover and for screen readers. */
export function useBottomBarItemHint() {
  const gt = useGT();
  const locale = useLocale();
  const nameOf = useBottomBarItemName();
  const speedText = useSpeedText();
  return (item: string, readings: BottomBarReadings): string => {
    const name = nameOf(item, readings);
    const poolId = bottomBarPoolId(item);
    if (poolId !== null) {
      const pool = poolOf(readings, poolId);
      const percent = pool ? homeLimitPercent(pool, pool.remaining) : null;
      return percent === null ? name : gt`${{ provider: name }}: ${{ percent }}% left`;
    }
    if (item === "speed") {
      return readings.speed === null
        ? name
        : gt`Last turn: ${{ speed: speedText(readings.speed.tokensPerSecond) }}`;
    }
    return readings.usage.state === "ready"
      ? gt`${{ tokens: formatTokens(readings.usage.data.totalTokens, locale) }} tokens in the last 30 days`
      : name;
  };
}

/** Holds the place of a reading that is loading or that its source does not report. */
const NO_READING = "–";

export function BottomBarItemIcon({ item }: { readonly item: string }) {
  const poolId = bottomBarPoolId(item);
  if (poolId === null) {
    return item === "speed" ? <ZapIcon aria-hidden /> : <ChartNoAxesColumnIcon aria-hidden />;
  }
  const provider = limitProvider(poolId);
  return provider ? (
    <ProviderInstanceIcon
      driverKind={provider.driverKind}
      displayName={provider.label}
      className="size-3.5"
      iconClassName="size-3.5 fill-current text-current"
    />
  ) : (
    <GaugeIcon aria-hidden />
  );
}

/** What the bar shows for an item: its icon and its number. */
export function BottomBarItemFace({
  item,
  readings,
}: {
  readonly item: string;
  readonly readings: BottomBarReadings;
}) {
  const gt = useGT();
  const locale = useLocale();
  const speedText = useSpeedText();
  const poolId = bottomBarPoolId(item);
  let value: ReactNode = NO_READING;
  let urgent = false;
  if (poolId !== null) {
    const pool = poolOf(readings, poolId);
    const percent = pool ? homeLimitPercent(pool, pool.remaining) : null;
    if (percent !== null) value = gt`${{ percent }}%`;
    urgent =
      pool !== undefined && homeLimitIsUrgent(homeLimitVerdict(pool, readings.now), readings.now);
  } else if (item === "speed") {
    if (readings.speed !== null) value = speedText(readings.speed.tokensPerSecond);
  } else if (readings.usage.state === "ready") {
    value = formatTokens(readings.usage.data.totalTokens, locale);
  }
  return (
    <>
      <BottomBarItemIcon item={item} />
      {poolId !== null && limitProvider(poolId) === null ? (
        <span dir="auto">{poolOf(readings, poolId)?.label ?? poolId}</span>
      ) : null}
      <span className={urgent ? "text-warning-foreground tabular-nums" : "tabular-nums"}>
        {value}
      </span>
    </>
  );
}

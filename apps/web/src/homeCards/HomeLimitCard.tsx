import {
  homeLimitChart,
  homeLimitIsUrgent,
  homeLimitPercent,
  homeLimitReading,
  homeLimitVerdict,
  type HomeLimitVerdict,
  type HomeSectionView,
} from "@t3tools/client-runtime/home-cards";
import { homeAreaPath, homeLinePath } from "@t3tools/client-runtime/home-cards-path";
import type { HomeLimitPool, HomeLimits } from "@t3tools/contracts/homeCards";
import { T, useGT, Var } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";

import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { HomeCard, HomeCardPlaceholder } from "./HomeCard";
import { HomeCardChart, type HomeChartLine } from "./HomeCardChart";
import {
  limitProvider,
  NEUTRAL_COLOR,
  useDayLabel,
  useMomentParts,
  useRunsOutText,
} from "./homeCardPresentation";

export function HomeLimitCard({
  id,
  view,
  now,
}: {
  readonly id: string;
  readonly view: HomeSectionView<HomeLimits>;
  readonly now: number;
}) {
  const gt = useGT();
  const provider = limitProvider(id);
  const pool =
    view.state === "ready" ? view.data.pools.find((candidate) => candidate.id === id) : undefined;
  const title = provider?.label ?? pool?.label ?? id;
  return (
    <HomeCard
      title={title}
      icon={
        provider ? (
          <ProviderInstanceIcon
            driverKind={provider.driverKind}
            displayName={provider.label}
            indicatorBackground="var(--background)"
            className="size-5"
            iconClassName="size-4 text-foreground/80"
          />
        ) : null
      }
      aside={pool ? <Verdict verdict={homeLimitVerdict(pool, now)} now={now} /> : null}
      staleSince={view.state === "ready" ? view.staleSince : null}
      now={now}
    >
      {view.state === "ready" && pool && pool.remaining !== null ? (
        <LimitBody
          limits={view.data}
          pool={pool}
          title={title}
          color={provider?.color ?? NEUTRAL_COLOR}
          now={now}
        />
      ) : view.state === "ready" ? (
        <HomeCardPlaceholder>{gt`No limit reported for this provider.`}</HomeCardPlaceholder>
      ) : (
        <HomeCardPlaceholder />
      )}
    </HomeCard>
  );
}

function Verdict({ verdict, now }: { readonly verdict: HomeLimitVerdict; readonly now: number }) {
  const gt = useGT();
  const runsOut = useRunsOutText()(verdict, now);
  if (verdict.kind === "unknown") return null;
  if (runsOut === null)
    return verdict.kind === "lasts" ? gt`Not running out` : gt`Lasts until reset`;
  return homeLimitIsUrgent(verdict, now) ? (
    <span className="flex items-center gap-1 font-medium text-warning-foreground">
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {runsOut}
    </span>
  ) : (
    runsOut
  );
}

function LimitBody({
  limits,
  pool,
  title,
  color,
  now,
}: {
  readonly limits: HomeLimits;
  readonly pool: HomeLimitPool;
  readonly title: string;
  readonly color: string;
  readonly now: number;
}) {
  const gt = useGT();
  const momentParts = useMomentParts();
  const dayLabel = useDayLabel();
  const chart = homeLimitChart(limits, pool);
  const percent = homeLimitPercent(pool, pool.remaining) ?? 0;
  const lines: HomeChartLine[] = chart.recorded.map((points, index) => {
    const line = homeLinePath(points);
    return { key: `recorded-${index}`, color, line, area: homeAreaPath(line, points) };
  });
  if (chart.projected.length > 1) {
    const line = homeLinePath(chart.projected);
    const area = homeAreaPath(line, chart.projected);
    lines.push({ key: "projected", color, line, area, projected: true });
  }

  const reset = pool.nextReset;
  const resetMoment = reset === null ? null : momentParts(reset.at, now);
  const gain = reset === null ? null : homeLimitPercent(pool, reset.gain);
  const end = homeLimitReading(limits, pool, limits.until);
  const endPercent = end === null ? null : homeLimitPercent(pool, end.remaining);

  const tooltip = (x: number) => {
    const at = limits.from + x * (limits.until - limits.from);
    const reading = homeLimitReading(limits, pool, at);
    if (reading === null) return null;
    const { time } = momentParts(at, now);
    return (
      <>
        <div className="mb-1 whitespace-nowrap text-muted-foreground">{`${dayLabel(at)} ${time}`}</div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-muted-foreground">
            {reading.projected ? <T>Projected</T> : <T context="remaining usage">Left</T>}
          </span>
          <span className="text-foreground tabular-nums">
            {homeLimitPercent(pool, reading.remaining)}%
          </span>
        </div>
      </>
    );
  };

  return (
    <>
      <div className="flex h-8 items-baseline justify-between gap-3">
        <span className="flex items-baseline gap-1.5">
          <T context="remaining usage percentage">
            <span className="text-2xl font-semibold text-foreground tabular-nums">
              <Var>{percent}</Var>%
            </span>{" "}
            <span className="text-sm text-muted-foreground">left</span>
          </T>
        </span>
        {resetMoment === null ? null : (
          <span className="flex min-w-0 items-baseline gap-1.5 text-xs text-muted-foreground tabular-nums">
            {resetMoment.day === null
              ? gt`Resets at ${{ time: resetMoment.time }}`
              : gt`Resets ${{ day: resetMoment.day }} ${{ time: resetMoment.time }}`}
            {/* With several accounts, one reset refills only a part of the pool. */}
            {pool.accountCount > 1 && gain !== null ? (
              <span className="font-medium text-foreground">{`+${gain}%`}</span>
            ) : null}
          </span>
        )}
      </div>
      <HomeCardChart lines={lines} top="100%" bottom="0" nowX={chart.nowX} tooltip={tooltip}>
        <span>{dayLabel(limits.from)}</span>
        <span
          className="absolute -translate-x-1/2"
          style={{ left: `${Math.min(0.85, Math.max(0.15, chart.nowX)) * 100}%` }}
        >
          <T context="the present on a time axis">Now</T>
        </span>
        <span>{dayLabel(limits.until)}</span>
      </HomeCardChart>
      {endPercent === null ? null : (
        <p className="sr-only">
          {gt`${{ provider: title }}: projected ${{ percent: endPercent }}% left on ${{ day: dayLabel(limits.until) }}.`}
        </p>
      )}
    </>
  );
}

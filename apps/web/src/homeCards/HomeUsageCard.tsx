import { homeUsageChart, type HomeSectionView } from "@t3tools/client-runtime/home-cards";
import { homeAreaPath, homeCurvePath } from "@t3tools/client-runtime/home-cards-path";
import type { HomeUsage } from "@t3tools/contracts/homeCards";
import { formatDayShort, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale, Var } from "gt-react";

import { HomeCard, HomeCardPlaceholder } from "./HomeCard";
import { HomeCardChart } from "./HomeCardChart";
import { familyColors } from "./homeCardPresentation";

export function HomeUsageCard({
  view,
  now,
}: {
  readonly view: HomeSectionView<HomeUsage>;
  readonly now: number;
}) {
  const gt = useGT();
  return (
    <HomeCard
      title={gt({ context: "tokens used" })`Usage`}
      aside={<T>Last 30 days</T>}
      staleSince={view.state === "ready" ? view.staleSince : null}
      now={now}
    >
      {view.state !== "ready" ? (
        <HomeCardPlaceholder />
      ) : view.data.totalTokens === 0 ? (
        <HomeCardPlaceholder>{gt`No usage in the last 30 days.`}</HomeCardPlaceholder>
      ) : (
        <UsageBody usage={view.data} />
      )}
    </HomeCard>
  );
}

function Dot({ color }: { readonly color: string }) {
  return <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />;
}

function UsageBody({ usage }: { readonly usage: HomeUsage }) {
  const gt = useGT();
  const locale = useLocale();
  const { peak, series } = homeUsageChart(usage);
  const colors = familyColors(series.map(({ label }) => label));
  const families = series.map(({ label, tokens, points }, index) => {
    const line = homeCurvePath(points);
    return {
      key: label ?? "",
      label: label ?? gt({ context: "remaining model families" })`Other`,
      color: colors[index]!,
      tokens,
      line,
      area: homeAreaPath(line, points),
    };
  });
  const day = (index: number) => formatDayShort(usage.days[index] ?? "", locale);
  const lastDay = usage.days.length - 1;

  const tooltip = (x: number) => {
    const index = Math.round(x * lastDay);
    return (
      <>
        <div className="mb-1 text-muted-foreground">{day(index)}</div>
        {families.map(({ key, label, color, tokens }) => (
          <div key={key} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Dot color={color} />
              {label}
            </span>
            <span className="text-foreground tabular-nums">
              {formatTokens(tokens[index] ?? 0, locale)}
            </span>
          </div>
        ))}
      </>
    );
  };

  return (
    <>
      <div className="flex h-8 items-baseline justify-between gap-3">
        <span className="flex items-baseline gap-1.5">
          <T>
            <span className="text-2xl font-semibold text-foreground tabular-nums">
              <Var>{formatTokens(usage.totalTokens, locale)}</Var>
            </span>{" "}
            <span className="text-sm text-muted-foreground">tokens</span>
          </T>
        </span>
        {usage.totalCost === null ? null : (
          <span className="text-xs text-muted-foreground tabular-nums">
            {gt`${{ cost: formatUsd(usage.totalCost, locale) }} estimated`}
          </span>
        )}
      </div>
      <HomeCardChart lines={families} top={formatTokens(peak, locale)} bottom="0" tooltip={tooltip}>
        <span>{day(0)}</span>
        {lastDay === 0 ? null : <span>{day(lastDay)}</span>}
      </HomeCardChart>
      <div aria-hidden className="flex flex-wrap gap-x-3 gap-y-0.5 text-2xs text-muted-foreground">
        {families.map(({ key, label, color }) => (
          <span key={key} className="flex items-center gap-1.5">
            <Dot color={color} />
            {label}
          </span>
        ))}
      </div>
      <div className="sr-only">
        <table>
          <caption>{gt`Daily tokens by model family`}</caption>
          <thead>
            <tr>
              <th scope="col">{gt`Day`}</th>
              {families.map(({ key, label }) => (
                <th key={key} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {usage.days.map((date, index) => (
              <tr key={date}>
                <th scope="row">{day(index)}</th>
                {families.map(({ key, tokens }) => (
                  <td key={key}>{formatTokens(tokens[index] ?? 0, locale)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

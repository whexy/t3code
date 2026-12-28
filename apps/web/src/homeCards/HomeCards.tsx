import { useAtomValue } from "@effect/atom-react";
import {
  homeLimitIsUrgent,
  homeLimitPercent,
  homeLimitVerdict,
  homeSectionView,
  planHomeCards,
  type HomeSectionView,
} from "@t3tools/client-runtime/home-cards";
import type { HomeLimits, HomeUsage } from "@t3tools/contracts/homeCards";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useGT, useLocale } from "gt-react";
import { ChartNoAxesColumnIcon, GaugeIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { Button } from "../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { useNowMinute } from "../hooks/useNowMinute";
import { cn } from "../lib/utils";
import { limitProvider, useRunsOutText } from "./homeCardPresentation";
import {
  homeCardsEnvironmentIdAtom,
  useHomeCardsQuery,
  useHomeCardsSettings,
} from "./homeCardsState";
import { HomeLimitCard } from "./HomeLimitCard";
import { HomeUsageCard } from "./HomeUsageCard";

/** Usage limits and usage as one line. Each reading opens its card. */
function useHomeCardsLine(): { readonly planned: boolean; readonly line: ReactNode } {
  const gt = useGT();
  const environmentId = useAtomValue(homeCardsEnvironmentIdAtom);
  const settings = useHomeCardsSettings(environmentId);
  const plan = settings === null ? null : planHomeCards(settings);
  const { data } = useHomeCardsQuery(plan === null ? null : environmentId);
  const now = Date.parse(`${useNowMinute()}:00Z`);

  if (plan === null || data === null) return { planned: plan !== null, line: null };

  const limits = homeSectionView(data.limits);
  const usage = homeSectionView(data.usage);
  const limitsFailed = plan.limits.length > 0 && limits.state === "failed";
  const usageFailed = plan.usage && usage.state === "failed";
  return {
    planned: true,
    line: (
      <>
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
          {limitsFailed
            ? null
            : plan.limits.map((id) => <LimitItem key={id} id={id} view={limits} now={now} />)}
          {/* Once for the source: beside a provider's logo it would read as that provider's outage. */}
          {limitsFailed || usageFailed ? (
            <SourceFailure>{gt`AI Quota unreachable`}</SourceFailure>
          ) : null}
        </div>
        {plan.usage && !usageFailed ? <UsageItem view={usage} now={now} /> : null}
      </>
    ),
  };
}

/**
 * The line at the bottom of a new thread. It takes only the space the centered composer leaves, so
 * it can never move the composer.
 */
export function HomeCards() {
  const { line } = useHomeCardsLine();
  if (line === null) return null;
  return (
    <div data-home-cards className="chat-composer-lane flex min-h-0 w-full flex-[1_1_0%] flex-col">
      <div className="mx-auto min-h-0 w-full max-w-(--chat-content-max-width) flex-1 [container:home-cards/size]">
        {/* A window without room for the line, as with an open phone keyboard, shows none. */}
        <div className="flex h-full flex-wrap content-end items-center justify-between gap-x-4 gap-y-1 px-2 pb-3 [@container_home-cards_(max-height:4rem)]:hidden">
          {line}
        </div>
      </div>
      <div aria-hidden className="h-[env(safe-area-inset-bottom)]" />
    </div>
  );
}

/** The space below a docked composer, which holds the line when there is one. */
export function DockedHomeCards() {
  const { planned, line } = useHomeCardsLine();
  return (
    <>
      {planned ? (
        // Its height is held while loading, so the composer does not move when the line arrives.
        <div
          data-home-cards
          className="@container/docked-home-cards pt-1 pb-1.5 [@media(max-height:34rem)]:hidden"
        >
          <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 px-2 sm:min-h-6">
            {line}
          </div>
        </div>
      ) : null}
      <div
        aria-hidden
        className={cn(
          "h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]",
          planned &&
            "[@media(min-height:34.01rem)]:h-[env(safe-area-inset-bottom)] sm:[@media(min-height:34.01rem)]:h-[env(safe-area-inset-bottom)]",
        )}
      />
    </>
  );
}

function LineItem({
  label,
  stale,
  align,
  card,
  children,
}: {
  readonly label: string;
  /** The source stopped answering, so the reading is an old one. */
  readonly stale: boolean;
  /** The side of the line it sits on, so its card stays within the composer's width. */
  readonly align: "start" | "end";
  readonly card: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <Popover>
      <PopoverTrigger
        render={<Button size="xs" variant="ghost-muted" className="pointer-events-auto" />}
      >
        <span className="sr-only">{label}</span>
        {children}
        {stale ? <TriangleAlertIcon role="img" aria-label={gt`Out of date`} /> : null}
      </PopoverTrigger>
      <PopoverPopup side="top" align={align} width="lg" padding="compact">
        {card}
      </PopoverPopup>
    </Popover>
  );
}

const isStale = (view: HomeSectionView<unknown>) =>
  view.state === "ready" && view.staleSince !== null;

function SourceFailure({ children }: { readonly children: string }) {
  return (
    <span className="flex items-center gap-1.5 px-2 text-xs text-muted-foreground">
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
      {children}
    </span>
  );
}

/** Holds the place of a reading that is loading or that its source does not report. */
function NoReading() {
  return <span aria-hidden>–</span>;
}

function LimitItem({
  id,
  view,
  now,
}: {
  readonly id: string;
  readonly view: HomeSectionView<HomeLimits>;
  readonly now: number;
}) {
  const gt = useGT();
  const runsOutText = useRunsOutText();
  const provider = limitProvider(id);
  const pool =
    view.state === "ready" ? view.data.pools.find((candidate) => candidate.id === id) : undefined;
  const percent = pool ? homeLimitPercent(pool, pool.remaining) : null;
  const verdict = pool ? homeLimitVerdict(pool, now) : null;
  const runsOut = verdict === null ? null : runsOutText(verdict, now);
  const name = provider?.label ?? pool?.label ?? id;
  return (
    <LineItem
      label={name}
      stale={isStale(view)}
      align="start"
      card={<HomeLimitCard id={id} view={view} now={now} />}
    >
      {provider ? (
        <ProviderInstanceIcon
          driverKind={provider.driverKind}
          displayName={provider.label}
          className="size-3.5"
          iconClassName="size-3.5 fill-current text-current"
        />
      ) : (
        <>
          <GaugeIcon aria-hidden />
          <span aria-hidden dir="auto">
            {name}
          </span>
        </>
      )}
      {percent === null ? (
        <NoReading />
      ) : (
        <span className="tabular-nums">{gt`${{ percent }}% left`}</span>
      )}
      {verdict === null || runsOut === null ? null : (
        <span
          className={cn(
            "tabular-nums",
            homeLimitIsUrgent(verdict, now)
              ? "text-warning-foreground"
              : "@max-md/docked-home-cards:hidden",
          )}
        >
          {runsOut}
        </span>
      )}
    </LineItem>
  );
}

function UsageItem({
  view,
  now,
}: {
  readonly view: HomeSectionView<HomeUsage>;
  readonly now: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  return (
    <LineItem
      label={gt({ context: "tokens used" })`Usage`}
      stale={isStale(view)}
      align="end"
      card={<HomeUsageCard view={view} now={now} />}
    >
      <ChartNoAxesColumnIcon aria-hidden />
      {view.state === "ready" ? (
        <span className="tabular-nums">
          {gt`${{ tokens: formatTokens(view.data.totalTokens, locale) }} tokens`}
        </span>
      ) : (
        <NoReading />
      )}
    </LineItem>
  );
}

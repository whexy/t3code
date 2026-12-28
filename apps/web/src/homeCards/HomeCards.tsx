import { useAtomValue } from "@effect/atom-react";
import {
  homeLimitIsUrgent,
  homeLimitPercent,
  homeLimitVerdict,
  homeSectionView,
  homeStatusHeadline,
  planHomeCards,
  type HomeSectionView,
} from "@t3tools/client-runtime/home-cards";
import type {
  HomeCardsSettings,
  HomeLimits,
  HomeStatus,
  HomeUsage,
} from "@t3tools/contracts/homeCards";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useGT, useLocale } from "gt-react";
import {
  ChartNoAxesColumnIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  GaugeIcon,
  TriangleAlertIcon,
} from "lucide-react";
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
import { HomeStatusCard } from "./HomeStatusCard";
import { HomeUsageCard } from "./HomeUsageCard";

/**
 * Usage limits, usage and service status as one line at the bottom of a new thread. Each reading
 * opens its card. The line takes only the space the centered composer leaves, so it can never move
 * the composer.
 */
export function HomeCards() {
  const gt = useGT();
  const environmentId = useAtomValue(homeCardsEnvironmentIdAtom);
  const settings = useHomeCardsSettings(environmentId);
  const plan = settings === null ? null : planHomeCards(settings);
  const { data } = useHomeCardsQuery(plan === null ? null : environmentId);
  const now = Date.parse(`${useNowMinute()}:00Z`);

  if (settings === null || plan === null || data === null) return null;

  const limits = homeSectionView(data.limits);
  const usage = homeSectionView(data.usage);
  const status = homeSectionView(data.status);
  const limitsFailed = plan.limits.length > 0 && limits.state === "failed";
  const usageFailed = plan.usage && usage.state === "failed";
  return (
    <div data-home-cards className="chat-composer-lane flex min-h-0 w-full flex-[1_1_0%] flex-col">
      <div className="mx-auto min-h-0 w-full max-w-(--chat-content-max-width) flex-1 [container:home-cards/size]">
        {/* A window without room for the line, as with an open phone keyboard, shows none. */}
        <div className="flex h-full flex-wrap content-end items-center justify-between gap-x-4 gap-y-1 px-2 pb-3 [@container_home-cards_(max-height:4rem)]:hidden">
          <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
            {limitsFailed
              ? null
              : plan.limits.map((id) => <LimitItem key={id} id={id} view={limits} now={now} />)}
            {/* Once for the source: beside a provider's logo it would read as that provider's outage. */}
            {limitsFailed || usageFailed ? (
              <SourceFailure>{gt`AI Quota unreachable`}</SourceFailure>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
            {!plan.status ? null : status.state === "failed" ? (
              <SourceFailure>{gt`Prometheus unreachable`}</SourceFailure>
            ) : (
              <StatusItem settings={settings} view={status} now={now} />
            )}
            {plan.usage && !usageFailed ? <UsageItem view={usage} now={now} /> : null}
          </div>
        </div>
      </div>
      <div aria-hidden className="h-[env(safe-area-inset-bottom)]" />
    </div>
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
            homeLimitIsUrgent(verdict, now) && "text-warning-foreground",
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

function StatusItem({
  settings,
  view,
  now,
}: {
  readonly settings: HomeCardsSettings;
  readonly view: HomeSectionView<HomeStatus>;
  readonly now: number;
}) {
  const gt = useGT();
  const headline = view.state === "ready" ? homeStatusHeadline(settings, view.data) : null;
  const text = () => {
    if (headline === null) return null;
    const { state, name, count } = headline;
    if (state === "up") return gt`All ${{ count }} up`;
    if (state === "down") return name === null ? gt`${{ count }} down` : gt`${{ name }} down`;
    return name === null ? gt`${{ count }} not found` : gt`${{ name }} not found`;
  };
  return (
    <LineItem
      label={gt({ context: "health of services and machines" })`Status`}
      stale={isStale(view)}
      align="end"
      card={<HomeStatusCard settings={settings} view={view} now={now} />}
    >
      {headline?.state === "down" ? (
        <CircleXIcon aria-hidden className="text-error-foreground" />
      ) : headline?.state === "up" ? (
        <CircleCheckIcon aria-hidden />
      ) : (
        <CircleHelpIcon aria-hidden className={cn(headline && "text-warning-foreground")} />
      )}
      {headline === null ? <NoReading /> : <span>{text()}</span>}
    </LineItem>
  );
}

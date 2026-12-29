import {
  bottomBarPoolId,
  latestTurnSpeed,
  type TurnSpeed,
} from "@t3tools/client-runtime/bottom-bar";
import type { HomeSectionView } from "@t3tools/client-runtime/home-cards";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useClientSettings } from "../hooks/useSettings";
import { cn } from "../lib/utils";
import {
  BottomBarItemFace,
  type BottomBarReadings,
  useBottomBarItemHint,
  useBottomBarReadings,
} from "./bottomBarItems";
import { HomeLimitCard } from "./HomeLimitCard";
import { HomeUsageCard } from "./HomeUsageCard";
import { SpeedCard } from "./SpeedCard";

export const BOTTOM_BAR_FILLED_CLASS_NAME = "rounded-lg bg-muted/60";

/** The bottom bar's items. `planned` is known before the numbers are, so its place can be held. */
function useBottomBar(speed: TurnSpeed | null): {
  readonly planned: boolean;
  readonly line: ReactNode;
} {
  const gt = useGT();
  const readings = useBottomBarReadings(speed);
  const { layout, hasQuota, limits, usage } = readings;
  const comesFromQuota = (item: string) => item !== "speed";
  const planned = [...layout.left, ...layout.right].filter(
    (item) => hasQuota || !comesFromQuota(item),
  );
  const failed = (item: string) =>
    bottomBarPoolId(item) !== null
      ? limits.state === "failed"
      : item === "usage" && usage.state === "failed";
  const loading = hasQuota && limits.state === "loading" && usage.state === "loading";
  const shown = planned.filter(
    (item) => !failed(item) && (comesFromQuota(item) ? !loading : speed !== null),
  );
  const unreachable = planned.some(failed);
  const lane = (items: readonly string[]) =>
    items
      .filter((item) => shown.includes(item))
      .map((item) => <BottomBarItem key={item} item={item} readings={readings} />);
  return {
    planned: planned.length > 0,
    line:
      shown.length === 0 && !unreachable ? null : (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-1">
            {/* Once for the source: beside a provider's logo it would read as that provider's outage. */}
            {unreachable ? (
              <SharedTooltipTrigger
                render={<span className="pointer-events-auto flex px-2 py-1" />}
                label={gt`AI Quota unreachable`}
              >
                <TriangleAlertIcon
                  role="img"
                  aria-label={gt`AI Quota unreachable`}
                  className="size-3.5 text-warning-foreground"
                />
              </SharedTooltipTrigger>
            ) : null}
            {lane(layout.left)}
          </div>
          <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-x-1">
            {lane(layout.right)}
          </div>
        </>
      ),
  };
}

/**
 * The bar on a new thread. It takes only the space the centered composer leaves, so it can never
 * move the composer.
 */
export function HomeCards() {
  const { line } = useBottomBar(null);
  const filled = useClientSettings((settings) => settings.bottomBarFilled);
  if (line === null) return null;
  return (
    <div data-home-cards className="chat-composer-lane flex min-h-0 w-full flex-[1_1_0%] flex-col">
      <div className="mx-auto min-h-0 w-full max-w-(--chat-content-max-width) flex-1 [container:home-cards/size]">
        {/* A window without room for the line, as with an open phone keyboard, shows none. */}
        <div className="flex h-full flex-col justify-end pb-3 [@container_home-cards_(max-height:4rem)]:hidden">
          <div
            className={cn(
              "flex flex-wrap items-center gap-x-4 px-2 py-0.5",
              filled && BOTTOM_BAR_FILLED_CLASS_NAME,
            )}
          >
            {line}
          </div>
        </div>
      </div>
      <div aria-hidden className="h-[env(safe-area-inset-bottom)]" />
    </div>
  );
}

/** The space below a docked composer, which holds the bar when there is one. */
export function DockedHomeCards({
  providerTurns,
}: {
  readonly providerTurns: readonly OrchestrationV2ProviderTurn[];
}) {
  const { planned, line } = useBottomBar(latestTurnSpeed(providerTurns));
  const filled = useClientSettings((settings) => settings.bottomBarFilled);
  return (
    <>
      {planned ? (
        // Its height is held while loading, so the composer does not move when the line arrives.
        <div data-home-cards className="pt-1 pb-1.5 [@media(max-height:34rem)]:hidden">
          <div
            className={cn(
              "flex min-h-7 flex-wrap items-center gap-x-4 px-2 sm:min-h-6",
              filled && line !== null && BOTTOM_BAR_FILLED_CLASS_NAME,
            )}
          >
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

const isStale = (view: HomeSectionView<unknown>) =>
  view.state === "ready" && view.staleSince !== null;

function BottomBarItem({
  item,
  readings,
}: {
  readonly item: string;
  readonly readings: BottomBarReadings;
}) {
  const gt = useGT();
  const reading = useBottomBarItemHint()(item, readings);
  const { limits, usage, speed, now, layout } = readings;
  const poolId = bottomBarPoolId(item);
  // The source stopped answering, so the number is an old one.
  const stale = item === "speed" ? false : isStale(poolId === null ? usage : limits);
  const hint = stale ? `${reading} · ${gt`Out of date`}` : reading;
  return (
    <Popover>
      <SharedTooltipTrigger
        render={<span className="pointer-events-auto flex shrink-0" />}
        label={hint}
      >
        <PopoverTrigger render={<Button size="xs" variant="ghost-muted" aria-label={hint} />}>
          <BottomBarItemFace item={item} readings={readings} />
          {stale ? <TriangleAlertIcon aria-hidden /> : null}
        </PopoverTrigger>
      </SharedTooltipTrigger>
      <PopoverPopup
        side="top"
        align={layout.left.includes(item) ? "start" : "end"}
        width={item === "speed" ? "sm" : "lg"}
        padding="compact"
      >
        {poolId !== null ? (
          <HomeLimitCard id={poolId} view={limits} now={now} />
        ) : item === "usage" ? (
          <HomeUsageCard view={usage} now={now} />
        ) : speed !== null ? (
          <SpeedCard speed={speed} now={now} />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

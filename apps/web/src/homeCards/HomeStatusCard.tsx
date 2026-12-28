import {
  homeStatusSummary,
  type HomeSectionView,
  type HomeStatusRow,
} from "@t3tools/client-runtime/home-cards";
import type { HomeCardsSettings, HomeStatus } from "@t3tools/contracts/homeCards";
import { T, useGT, Var } from "gt-react";
import { CircleCheckIcon, CircleHelpIcon, CircleXIcon } from "lucide-react";

import { HomeCard, HomeCardPlaceholder } from "./HomeCard";

export function HomeStatusCard({
  settings,
  view,
  now,
}: {
  readonly settings: HomeCardsSettings;
  readonly view: HomeSectionView<HomeStatus>;
  readonly now: number;
}) {
  const gt = useGT();
  return (
    <HomeCard
      title={gt({ context: "health of services and machines" })`Status`}
      staleSince={view.state === "ready" ? view.staleSince : null}
      now={now}
    >
      {view.state === "ready" ? (
        <StatusBody settings={settings} status={view.data} />
      ) : (
        <HomeCardPlaceholder />
      )}
    </HomeCard>
  );
}

function StatusBody({
  settings,
  status,
}: {
  readonly settings: HomeCardsSettings;
  readonly status: HomeStatus;
}) {
  const gt = useGT();
  const { services, machines, rows } = homeStatusSummary(settings, status);
  const troubled = rows.filter((row) => row.state !== "up");
  const up = rows.filter((row) => row.state === "up");
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-5 text-sm text-muted-foreground">
        {services.total === 0 ? null : (
          <span>
            <T>
              <span className="text-2xl font-semibold text-foreground tabular-nums">
                <Var>{`${services.up}/${services.total}`}</Var>
              </span>{" "}
              services up
            </T>
          </span>
        )}
        {machines.total === 0 ? null : (
          <span>
            <T>
              <span className="text-2xl font-semibold text-foreground tabular-nums">
                <Var>{`${machines.up}/${machines.total}`}</Var>
              </span>{" "}
              machines online
            </T>
          </span>
        )}
      </div>
      {troubled.length === 0 ? null : (
        <ul className="flex flex-col gap-1 text-xs">
          {troubled.map((row) => (
            <li key={row.id} className="flex min-w-0 items-center gap-1.5">
              {row.state === "down" ? (
                <CircleXIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />
              ) : (
                <CircleHelpIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
              )}
              <TargetName row={row} />
              <span className="ms-auto shrink-0 text-muted-foreground">
                {row.state === "down" ? (
                  <T context="a service or machine is not running">Down</T>
                ) : (
                  <T context="a service or machine is no longer discovered">Not found</T>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {up.length === 0 ? null : (
        <ul
          aria-label={gt({ context: "services and machines that are running" })`Up`}
          className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground"
        >
          {up.map((row) => (
            <li key={row.id} className="flex min-w-0 max-w-full items-center gap-1.5">
              <CircleCheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
              <TargetName row={row} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function TargetName({ row }: { readonly row: HomeStatusRow }) {
  return (
    <span dir="ltr" className="flex min-w-0 items-baseline gap-1">
      <span className="truncate text-foreground">{row.label}</span>
      {row.group === null || row.group === row.label ? null : (
        <span className="truncate text-2xs text-muted-foreground">{row.group}</span>
      )}
    </span>
  );
}

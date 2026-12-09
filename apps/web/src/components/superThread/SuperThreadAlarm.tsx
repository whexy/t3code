/* oxlint-disable t3code/no-untranslated-copy -- fork-only super thread UI, English until translated */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { formatSuperThreadAlarmInterval } from "@t3tools/client-runtime/state/super-thread-presentation";
import { superThreadAlarmState } from "@t3tools/client-runtime/state/super-threads";
import { TimerIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp } from "../../timestampFormat";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "../chat/threadDetailsPanelStyles";

function useAlarmCopy(shell: EnvironmentThreadShell | null) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const alarm = shell === null ? null : superThreadAlarmState(shell);
  if (alarm === null) return null;
  return {
    reason: alarm.reason,
    interval: `every ${formatSuperThreadAlarmInterval(alarm.everyMinutes)}`,
    next:
      alarm.nextRingAt === null
        ? "Counts down once this turn ends"
        : `Next check by ${formatShortTimestamp(alarm.nextRingAt, timestampFormat)}`,
  };
}

/** The sidebar header's mark for a set alarm; the header's tooltip carries the details. */
export function SuperThreadAlarmMark(props: { readonly shell: EnvironmentThreadShell }) {
  const copy = useAlarmCopy(props.shell);
  if (copy === null) return null;
  return (
    // Gives way to the settle action like the header's count does.
    <span className="inline-flex shrink-0 group-hover/project-folder:invisible group-has-[[data-sidebar-action-for]:focus]/project-folder:invisible pointer-coarse:invisible">
      <TimerIcon aria-hidden className="size-3 text-sidebar-muted-foreground" />
      <span className="sr-only">Alarm set</span>
    </span>
  );
}

export function SuperThreadAlarmTooltipLines(props: { readonly shell: EnvironmentThreadShell }) {
  const copy = useAlarmCopy(props.shell);
  if (copy === null) return null;
  return (
    <span className="mt-1 flex max-w-72 flex-col text-muted-foreground">
      <span className="text-foreground">Alarm {copy.interval}</span>
      <span>{copy.reason}</span>
      <span>{copy.next}</span>
    </span>
  );
}

/** The details card's alarm rows: how often it checks, what it watches, and when it rings next. */
export function SuperThreadAlarmRows(props: { readonly shell: EnvironmentThreadShell | null }) {
  const copy = useAlarmCopy(props.shell);
  if (copy === null) return null;
  return (
    <div className="flex flex-col pb-1.5">
      <div className={cn(THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS, "flex items-center")}>
        <TimerIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
        <span className="shrink-0">Alarm</span>
        <span className="ml-auto shrink-0 ps-2 text-xs font-normal tabular-nums text-muted-foreground">
          {copy.interval}
        </span>
      </div>
      <p className="-mt-1 line-clamp-3 ps-9 pe-2.5 text-xs text-muted-foreground">{copy.reason}</p>
      <p className="mt-0.5 ps-9 pe-2.5 text-xs text-muted-foreground/80">{copy.next}</p>
    </div>
  );
}

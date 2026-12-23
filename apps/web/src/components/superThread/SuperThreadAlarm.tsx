import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  formatSuperThreadAlarmInterval,
  superThreadAlarmState,
} from "@t3tools/client-runtime/state/super-threads";
import { useGT, useMessages } from "gt-react";
import { TimerIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp } from "../../timestampFormat";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "../chat/threadDetailsPanelStyles";

function useAlarmCopy(shell: EnvironmentThreadShell | null) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const alarm = shell === null ? null : superThreadAlarmState(shell);
  if (alarm === null) return null;
  return {
    reason: alarm.reason,
    interval: gt`every ${{ interval: formatSuperThreadAlarmInterval(alarm.everyMinutes, messages) }}`,
    next:
      alarm.nextRingAt === null
        ? gt`Counts down once this turn ends`
        : gt`Next check by ${{ time: formatShortTimestamp(alarm.nextRingAt, timestampFormat) }}`,
  };
}

/** The details card's alarm rows: how often it checks, what it watches, and when it rings next. */
export function SuperThreadAlarmRows(props: { readonly shell: EnvironmentThreadShell | null }) {
  const gt = useGT();
  const copy = useAlarmCopy(props.shell);
  if (copy === null) return null;
  return (
    <div className="flex flex-col pb-1.5">
      <div className={cn(THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS, "flex items-center")}>
        <TimerIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
        <span className="shrink-0">{gt({
          context: "noun, a super thread's recurring check",
        })`Alarm`}</span>
        <span className="ml-auto shrink-0 ps-2 text-xs font-normal tabular-nums text-muted-foreground">
          {copy.interval}
        </span>
      </div>
      <p className="-mt-1 line-clamp-3 ps-9 pe-2.5 text-xs text-muted-foreground">{copy.reason}</p>
      <p className="mt-0.5 ps-9 pe-2.5 text-xs text-muted-foreground/80">{copy.next}</p>
    </div>
  );
}

import {
  homeLimitProviderKind,
  homeUsageFamilyKind,
  type HomeLimitVerdict,
} from "@t3tools/client-runtime/home-cards";
import { weekdayShortLabel } from "@t3tools/client-runtime/weekday-label";
import { useGT, useLocale } from "gt-react";

import { PROVIDER_PRESENTATION } from "../components/usage/usageProviders";
import { usePrimarySettings } from "../hooks/useSettings";
import { formatShortTimestamp } from "../timestampFormat";

const DAY_MS = 24 * 60 * 60_000;

/** The Usage page's name, color and icon for a quota provider, or null for an unknown one. */
export function limitProvider(poolId: string) {
  const kind = homeLimitProviderKind(poolId);
  return kind === null ? null : PROVIDER_PRESENTATION[kind];
}

export const NEUTRAL_COLOR = "var(--muted-foreground)";

const neutralShade = (index: number) =>
  `color-mix(in oklab, var(--muted-foreground) ${Math.max(30, 100 - index * 30)}%, var(--background))`;

/** One color per family. Families without a provider color get grays that differ from each other. */
export function familyColors(labels: readonly (string | null)[]): readonly string[] {
  let neutrals = 0;
  return labels.map((label) => {
    const kind = label === null ? null : homeUsageFamilyKind(label);
    return kind === null ? neutralShade(neutrals++) : PROVIDER_PRESENTATION[kind].color;
  });
}

/** Local midnights apart, so a clock change does not shift the day. */
function daysBetween(from: Date, to: Date): number {
  const midnight = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((midnight(to) - midnight(from)) / DAY_MS);
}

const shortDate = (date: Date, locale: string) =>
  date.toLocaleDateString(locale, { month: "short", day: "numeric" });

/** Splits an instant into its time and its day, which is null today. */
export function useMomentParts() {
  const locale = useLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  return (at: number, now: number): { readonly day: string | null; readonly time: string } => {
    const date = new Date(at);
    const days = daysBetween(new Date(now), date);
    return {
      day:
        days === 0
          ? null
          : Math.abs(days) < 7
            ? weekdayShortLabel(date.getDay(), locale)
            : shortDate(date, locale),
      time: formatShortTimestamp(date.toISOString(), timestampFormat),
    };
  };
}

/** Says when a limit runs out, or null when it does not. */
export function useRunsOutText() {
  const gt = useGT();
  const momentParts = useMomentParts();
  return (verdict: HomeLimitVerdict, now: number): string | null => {
    if (verdict.kind === "empty") return gt`Used up`;
    if (verdict.kind !== "runsOut") return null;
    const { day, time } = momentParts(verdict.at, now);
    return day === null ? gt`Runs out at ${{ time }}` : gt`Runs out ${{ day }} ${{ time }}`;
  };
}

/** The axis label for an instant: its date, since a limit chart's ten days repeat weekdays. */
export function useDayLabel() {
  const locale = useLocale();
  return (at: number) => shortDate(new Date(at), locale);
}

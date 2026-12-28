import { T, useGT, useMessages } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { usePrimarySettings } from "../hooks/useSettings";
import { formatDayAwareTimestamp } from "../timestampFormat";

/** What a reading at the bottom of a thread opens. The popover around it supplies the frame. */
export function HomeCard({
  icon,
  title,
  aside,
  staleSince = null,
  now,
  children,
}: {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly aside?: ReactNode;
  readonly staleSince?: number | null;
  readonly now: number;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  return (
    <section
      aria-label={title}
      // Positioned, so the text for screen readers stays inside the popover.
      className="relative flex min-w-0 flex-col gap-2 py-1"
    >
      <div className="flex min-h-5 items-center justify-between gap-3">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
          {icon}
          <span dir="auto" className="truncate">
            {title}
          </span>
        </h2>
        {aside ? (
          <div className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
            {aside}
          </div>
        ) : null}
      </div>
      {children}
      {staleSince === null ? null : (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <TriangleAlertIcon aria-hidden className="size-3 shrink-0" />
          {gt`Could not refresh. Last read: ${{
            time: formatDayAwareTimestamp(
              new Date(staleSince).toISOString(),
              timestampFormat,
              now,
              undefined,
              m,
            ),
          }}`}
        </p>
      )}
    </section>
  );
}

/** Fills a chart card before it has data, at the height it has with data. */
export function HomeCardPlaceholder({ children }: { readonly children?: ReactNode }) {
  return (
    <div className="flex min-h-28.5 items-center justify-center text-center text-xs text-muted-foreground">
      {children ?? (
        <span role="status" className="sr-only">
          <T>Loading…</T>
        </span>
      )}
    </div>
  );
}

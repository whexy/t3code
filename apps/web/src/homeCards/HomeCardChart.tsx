import {
  HOME_CHART_HEIGHT,
  HOME_CHART_WIDTH,
  homeChartX,
  homeChartY,
} from "@t3tools/client-runtime/home-cards-path";
import { type MouseEvent, type ReactNode, useState } from "react";

export interface HomeChartLine {
  readonly key: string;
  readonly color: string;
  readonly line: string;
  readonly area: string;
  /** Drawn dashed over a fainter fill. */
  readonly projected?: boolean;
}

const GRID = [1, 0.5, 0];

/**
 * The Usage page's chart at card size. It is hidden from screen readers and works by hover only, so
 * the card that uses it also says in words or a table what it shows.
 */
export function HomeCardChart({
  lines,
  top,
  bottom,
  nowX,
  tooltip,
  children,
}: {
  readonly lines: readonly HomeChartLine[];
  /** The value at the top and bottom grid lines. */
  readonly top: string;
  readonly bottom: string;
  readonly nowX?: number;
  /** What the tooltip says at a position between 0 and 1, or null for no tooltip there. */
  readonly tooltip: (x: number) => ReactNode;
  /** The labels under the plot. */
  readonly children: ReactNode;
}) {
  const [hoverX, setHoverX] = useState<number | null>(null);
  const hovered = hoverX === null ? null : tooltip(hoverX);

  const handleMove = (event: MouseEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width === 0) return;
    setHoverX(Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)));
  };

  const rule = (x: number) => (
    <line
      x1={homeChartX(x)}
      x2={homeChartX(x)}
      y1={0}
      y2={HOME_CHART_HEIGHT}
      stroke="currentColor"
      strokeWidth={1}
      className="text-muted-foreground"
      vectorEffect="non-scaling-stroke"
    />
  );

  return (
    // Time runs left to right in every language.
    <div aria-hidden dir="ltr" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
      <div className="flex h-14 flex-col justify-between text-end text-3xs text-muted-foreground tabular-nums">
        <span className="-mt-1">{top}</span>
        <span className="-mb-1">{bottom}</span>
      </div>
      <div className="relative h-14" onMouseMove={handleMove} onMouseLeave={() => setHoverX(null)}>
        <svg
          className="size-full"
          viewBox={`0 0 ${HOME_CHART_WIDTH} ${HOME_CHART_HEIGHT}`}
          preserveAspectRatio="none"
        >
          {GRID.map((y) => (
            <line
              key={y}
              x1={0}
              x2={HOME_CHART_WIDTH}
              y1={homeChartY(y)}
              y2={homeChartY(y)}
              stroke="currentColor"
              strokeWidth={1}
              className="text-border"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {lines.map(({ key, color, area, projected }) => (
            <path key={key} d={area} fill={color} fillOpacity={projected ? 0.05 : 0.12} />
          ))}
          {nowX === undefined ? null : rule(nowX)}
          {lines.map(({ key, color, line, projected }) => (
            <path
              key={key}
              d={line}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeDasharray={projected ? "4 4" : undefined}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {hoverX === null || hovered === null ? null : rule(hoverX)}
        </svg>
        {hoverX === null || hovered === null ? null : (
          // Grows upward from the plot, so it never adds to what the page scrolls.
          <div
            className="surface-glass pointer-events-none absolute bottom-0 z-10 min-w-32 rounded-xl border border-border/50 px-2.5 py-2 text-xs shadow-lg"
            style={
              hoverX < 0.5
                ? { left: `calc(${hoverX * 100}% + 0.75rem)` }
                : { right: `calc(${(1 - hoverX) * 100}% + 0.75rem)` }
            }
          >
            {hovered}
          </div>
        )}
      </div>
      <div className="relative col-start-2 flex h-3.5 justify-between text-3xs text-muted-foreground uppercase">
        {children}
      </div>
    </div>
  );
}

import type { HomeChartPoint } from "./homeCards.ts";

/** The drawing area of a home card chart. It stretches to fit, so strokes must not scale. */
export const HOME_CHART_WIDTH = 1000;
export const HOME_CHART_HEIGHT = 100;
// Room for the line's own width at the top and bottom edges.
const EDGE = 3;

export const homeChartX = (x: number) => x * HOME_CHART_WIDTH;
export const homeChartY = (y: number) => EDGE + (1 - y) * (HOME_CHART_HEIGHT - 2 * EDGE);

const at = (x: number, y: number) => `${x.toFixed(2)},${y.toFixed(2)}`;

/** Straight lines between the points, which draws steps and resets as they are. */
export function homeLinePath(points: readonly HomeChartPoint[]): string {
  return points
    .map(({ x, y }, index) => `${index === 0 ? "M" : "L"}${at(homeChartX(x), homeChartY(y))}`)
    .join(" ");
}

/** A curve through evenly spaced points that never rises above or falls below its neighbors. */
export function homeCurvePath(points: readonly HomeChartPoint[]): string {
  if (points.length < 3) return homeLinePath(points);
  const plotted = points.map(({ x, y }) => ({ x: homeChartX(x), y: homeChartY(y) }));
  const slope = (index: number) => {
    const from = plotted[index]!;
    const to = plotted[index + 1]!;
    return (to.y - from.y) / (to.x - from.x);
  };
  // The harmonic mean of the slopes on both sides keeps every segment monotone.
  const tangents = plotted.map((_, index) => {
    if (index === 0) return slope(0);
    if (index === plotted.length - 1) return slope(index - 1);
    const before = slope(index - 1);
    const after = slope(index);
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  return plotted
    .map((point, index) => {
      const from = plotted[index - 1];
      if (!from) return `M${at(point.x, point.y)}`;
      const third = (point.x - from.x) / 3;
      return `C${at(from.x + third, from.y + tangents[index - 1]! * third)} ${at(point.x - third, point.y - tangents[index]! * third)} ${at(point.x, point.y)}`;
    })
    .join(" ");
}

/** Closes a line down to the baseline for its fill. */
export function homeAreaPath(line: string, points: readonly HomeChartPoint[]): string {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return "";
  const base = homeChartY(0);
  return `${line} L${at(homeChartX(last.x), base)} L${at(homeChartX(first.x), base)} Z`;
}

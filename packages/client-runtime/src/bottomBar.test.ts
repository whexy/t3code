import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { latestTurnSpeed, moveBottomBarItem, resolveBottomBarLayout } from "./bottomBar.ts";

it("keeps saved places, adds missing items to their default lane and hides new limits", () => {
  const stored = { left: ["usage", "limit:codex", "usage", "later-item"], hidden: ["speed"] };
  expect(resolveBottomBarLayout(stored, ["codex", "xai"])).toEqual({
    left: ["usage", "limit:codex", "limit:claude"],
    right: [],
    hidden: ["speed", "limit:xai"],
  });
});

it("moves an item within a lane and between lanes", () => {
  const layout = { left: ["a", "b", "c"], right: ["d"], hidden: [] };
  expect(moveBottomBarItem(layout, "a", "left", "c").left).toEqual(["b", "a", "c"]);
  expect(moveBottomBarItem(layout, "a", "right", null)).toEqual({
    left: ["b", "c"],
    right: ["d", "a"],
    hidden: [],
  });
  expect(moveBottomBarItem(layout, "a", "left", "a")).toEqual(layout);
});

it("takes the speed from the latest measured turn of the main agent", () => {
  const turn = (end: number, modelTimeMs: number | undefined, root = true) => ({
    runAttemptId: (root ? "attempt" : null) as never,
    startedAt: DateTime.makeUnsafe(0),
    completedAt: DateTime.makeUnsafe(end),
    turnTokenUsage: {
      usageScope: "main_agent" as const,
      usageStatus: "complete" as const,
      hasSubagents: false,
      inputTokens: 1,
      outputTokens: 100,
      ...(modelTimeMs === undefined ? {} : { modelTimeMs }),
    },
  });
  expect(
    latestTurnSpeed([
      turn(9000, 4000),
      turn(5000, 1000),
      turn(10_000, undefined),
      turn(11_000, 1, false),
    ]),
  ).toEqual({ tokensPerSecond: 25, outputTokens: 100, modelTimeMs: 4000, waitMs: 5000 });
});

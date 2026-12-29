import type { HomeCardsSettings, HomeLimitPool, HomeLimits } from "@t3tools/contracts/homeCards";
import { describe, expect, it } from "vite-plus/test";

import {
  chooseHomeCardsEnvironment,
  homeLimitChart,
  homeLimitIsUrgent,
  homeLimitReading,
  homeLimitVerdict,
  homeUsageChart,
} from "./homeCards.ts";

const settings = (patch: Partial<HomeCardsSettings> = {}): HomeCardsSettings => ({
  quotaUrl: "",
  ...patch,
});

const pool = (patch: Partial<HomeLimitPool> = {}): HomeLimitPool => ({
  id: "claude",
  label: "Claude",
  windowMinutes: null,
  accountCount: 2,
  capacity: 200,
  remaining: 100,
  emptyAt: null,
  nextReset: { at: 60, gain: 100 },
  recorded: [
    { at: 0, remaining: 200 },
    { at: 10, remaining: 150 },
    { at: 20, remaining: null },
    { at: 30, remaining: 100 },
  ],
  projected: [
    { at: 40, remaining: 100 },
    { at: 60, remaining: 40 },
    { at: 60, remaining: 140 },
    { at: 100, remaining: 20 },
  ],
  ...patch,
});
const limits: HomeLimits = { now: 40, from: 0, until: 100, pools: [] };

describe("homeLimitVerdict", () => {
  it.each([
    ["dry before the reset", { emptyAt: 50 }, { kind: "runsOut", at: 50 }],
    ["dry only after the reset", { emptyAt: 90 }, { kind: "lastsUntilReset" }],
    ["dry with no reset ahead", { emptyAt: 90, nextReset: null }, { kind: "runsOut", at: 90 }],
    ["already dry", { remaining: 0, emptyAt: 40 }, { kind: "empty" }],
    // Without a burn rate, a null `emptyAt` must not read as a promise.
    ["no burn rate", { projected: [] }, { kind: "unknown" }],
  ] as const)("%s", (_, patch, verdict) => {
    expect(homeLimitVerdict(pool(patch), 40)).toEqual(verdict);
  });
});

it("warns only about a limit that is used up or runs out within a day", () => {
  const hour = 60 * 60_000;
  expect(homeLimitIsUrgent({ kind: "runsOut", at: 42 * hour }, 0)).toBe(false);
  expect(homeLimitIsUrgent({ kind: "runsOut", at: 23 * hour }, 0)).toBe(true);
  expect(homeLimitIsUrgent({ kind: "empty" }, 0)).toBe(true);
  expect(homeLimitIsUrgent({ kind: "lastsUntilReset" }, 0)).toBe(false);
});

describe("limit chart", () => {
  it("holds recorded values until the next reading, breaks at gaps and ends at now", () => {
    expect(homeLimitChart(limits, pool()).recorded).toEqual([
      [
        { x: 0, y: 1 },
        { x: 0.1, y: 1 },
        { x: 0.1, y: 0.75 },
        { x: 0.2, y: 0.75 },
      ],
      [
        { x: 0.3, y: 0.5 },
        { x: 0.4, y: 0.5 },
      ],
    ]);
  });

  it("reads steps, gaps and the projection on both sides of a reset", () => {
    const read = (at: number) => homeLimitReading(limits, pool(), at)?.remaining ?? null;
    expect([15, 25, 50, 60, 80, 100].map(read)).toEqual([150, null, 70, 140, 80, 20]);
  });
});

it("draws a single day of usage as a line across the chart", () => {
  const { series } = homeUsageChart({
    days: ["2026-12-28"],
    families: [{ id: "claude", label: "Claude", tokens: [80], cost: [0] }],
    totalTokens: 80,
    totalCost: null,
  });
  expect(series[0]?.points).toEqual([
    { x: 0, y: 1 },
    { x: 1, y: 1 },
  ]);
});

it("takes the cards from the primary environment, else the first connected one with a source", () => {
  const configured = settings({ quotaUrl: "https://quota.example" });
  const others = [
    { environmentId: "offline", connected: false, settings: configured },
    { environmentId: "first", connected: true, settings: configured },
  ];
  const primary = { environmentId: "primary", connected: true };
  expect(
    chooseHomeCardsEnvironment("primary", [...others, { ...primary, settings: configured }]),
  ).toBe("primary");
  expect(
    chooseHomeCardsEnvironment("primary", [...others, { ...primary, settings: settings() }]),
  ).toBe("first");
});

import type { HomeCardsSettings, HomeLimitPool, HomeLimits } from "@t3tools/contracts/homeCards";
import { describe, expect, it } from "vite-plus/test";

import {
  chooseHomeCardsEnvironment,
  homeCardOptions,
  homeLimitChart,
  homeLimitIsUrgent,
  homeLimitReading,
  homeLimitVerdict,
  homeStatusHeadline,
  homeStatusSummary,
} from "./homeCards.ts";

const settings = (patch: Partial<HomeCardsSettings> = {}): HomeCardsSettings => ({
  quotaUrl: "",
  prometheusUrl: "",
  usage: true,
  limits: [],
  services: [],
  machines: [],
  ...patch,
});

const pool = (patch: Partial<HomeLimitPool> = {}): HomeLimitPool => ({
  id: "claude",
  label: "Claude",
  windowMinutes: 10_080,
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

it("puts what is down in the status line before what is gone", () => {
  const machine = (label: string, up: boolean) => ({ id: label, label, group: null, up });
  const headline = (...machines: string[]) =>
    homeStatusHeadline(settings({ machines }), {
      services: [],
      machines: [machine("a", true), machine("b", false), machine("c", false)],
    });
  expect(headline("a")).toEqual({ state: "up", name: null, count: 1 });
  expect(headline("a", "b", "gone")).toEqual({ state: "down", name: "b", count: 1 });
  expect(headline("b", "c")).toEqual({ state: "down", name: null, count: 2 });
  expect(headline("a", "gone")).toEqual({ state: "missing", name: "gone", count: 1 });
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

describe("homeStatusSummary", () => {
  it("counts a chosen target that is gone as not up, and lists trouble first", () => {
    const service = (name: string, up: boolean) => ({
      id: `deployment/apps/${name}`,
      label: name,
      group: "apps",
      up,
    });
    const summary = homeStatusSummary(
      settings({
        services: ["deployment/apps/web", "deployment/old/gone", "deployment/apps/api"],
        machines: ["mars:9100"],
      }),
      {
        services: [service("api", false), service("unchosen", false), service("web", true)],
        machines: [{ id: "mars:9100", label: "mars", group: null, up: true }],
      },
    );
    expect(summary.services).toEqual({ up: 1, total: 3 });
    expect(summary.machines).toEqual({ up: 1, total: 1 });
    expect(summary.rows.map(({ label, group, state }) => [label, group, state])).toEqual([
      ["api", "apps", "down"],
      ["gone", "old", "missing"],
      ["mars", null, "up"],
      ["web", "apps", "up"],
    ]);
  });
});

it("keeps chosen ids that are no longer discovered in the picker", () => {
  const options = homeCardOptions(["old", "new"], [{ id: "new", label: "New", group: null }]);
  expect(options.map(({ id, found }) => [id, found])).toEqual([
    ["old", false],
    ["new", true],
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

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../serverSettings.ts";
import * as HomeCards from "./HomeCards.ts";

const HOUR = 3_600_000;

const quota = {
  now: 100 * HOUR,
  from: 28 * HOUR,
  until: 268 * HOUR,
  burn_hours: 48,
  providers: [
    {
      provider: "claude",
      label: "Claude",
      window: { id: "7d", minutes: 10080, label: "7-day limit" },
      account_count: 1,
      capacity: 100,
      remaining: 70,
      pool_empty_at: 300 * HOUR,
      next_reset: { at: 200 * HOUR, gain: 80 },
      recorded: { times: [28 * HOUR, 60 * HOUR, 100 * HOUR], pool: [100, null, 70] },
      projected: {
        times: [100 * HOUR, 200 * HOUR, 200 * HOUR, 300 * HOUR],
        pool: [70, 20, 100, 0],
      },
    },
    {
      provider: "codex",
      label: "Codex",
      window: { id: "7d", minutes: 10080 },
      account_count: 1,
      capacity: 100,
      remaining: 50,
      pool_empty_at: null,
      next_reset: null,
      recorded: { times: [28 * HOUR], pool: [50] },
    },
    { provider: "xai", label: "Grok", window: null, unreported: [{ id: "a", label: "Grok" }] },
  ],
};

const usage = {
  pricing: { enabled: false },
  totals: { processed: 30, cost: 0, requests: 4 },
  groups: [
    { key: "Claude", label: "Claude", series_tokens: [0, 5, 15], series_cost: [0, 0, 0] },
    { key: "GPT", label: "GPT", series_tokens: [0, 10, 0], series_cost: [0, 0, 0] },
  ],
  points: [{ point: "2026-12-25" }, { point: "2026-12-26" }, { point: "2026-12-27" }],
};

const sample = (metric: Record<string, string>, value: string) => ({ metric, value: [1, value] });
const workload = (kind: string, name: string, wanted: string, ready: string) => {
  const labels = { [kind]: name, namespace: "apps", job: "kube-state-metrics" };
  const [spec, status] =
    kind === "deployment"
      ? ["kube_deployment_spec_replicas", "kube_deployment_status_replicas_available"]
      : ["kube_statefulset_replicas", "kube_statefulset_status_replicas_ready"];
  return [
    sample({ __name__: spec, ...labels }, wanted),
    sample({ __name__: status, ...labels }, ready),
  ];
};
const status = {
  status: "success",
  data: {
    resultType: "vector",
    result: [
      ...workload("deployment", "web", "2", "1"),
      ...workload("deployment", "broken", "1", "0"),
      ...workload("deployment", "parked", "0", "0"),
      ...workload("statefulset", "db", "1", "1"),
      sample({ __name__: "up", job: "node", instance: "zed:9100" }, "0"),
      sample({ __name__: "up", job: "node", instance: "k8s-1" }, "1"),
      sample({ __name__: "up", job: "node", instance: "k8s-1", zone: "b" }, "1"),
    ],
  },
};

const setup = () => {
  const requests: URL[] = [];
  const failing = new Set<string>();
  const http = HttpClient.make((request, url) =>
    Effect.sync(() => {
      requests.push(url);
      const body = url.pathname.endsWith("/quota")
        ? quota
        : url.pathname.endsWith("/usage")
          ? usage
          : status;
      return HttpClientResponse.fromWeb(
        request,
        failing.has(url.host) ? new Response("down", { status: 503 }) : Response.json(body),
      );
    }),
  );
  const layer = HomeCards.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
    Layer.provideMerge(
      ServerSettings.layerTest({
        homeCards: { quotaUrl: "https://quota.test/base/", prometheusUrl: "https://prom.test" },
      }),
    ),
  );
  return { requests, failing, layer };
};

it.effect("maps both sources and shares one fetch between concurrent readers", () => {
  const { requests, layer } = setup();
  return Effect.gen(function* () {
    const cards = yield* HomeCards.HomeCards;
    const [snapshot] = yield* Effect.all(
      [cards.read({ timeZone: "Mars/Olympus" }), cards.read({ timeZone: "UTC" })],
      { concurrency: "unbounded" },
    );

    expect(requests.map((url) => `${url.host}${url.pathname}`).toSorted()).toEqual([
      "prom.test/api/v1/query",
      "quota.test/base/api/usage",
      "quota.test/base/api/usage/quota",
    ]);
    expect(snapshot.limits?.data?.pools).toEqual([
      {
        id: "claude",
        label: "Claude",
        windowMinutes: 10080,
        accountCount: 1,
        capacity: 100,
        remaining: 70,
        emptyAt: 300 * HOUR,
        nextReset: { at: 200 * HOUR, gain: 80 },
        recorded: [
          { at: 28 * HOUR, remaining: 100 },
          { at: 60 * HOUR, remaining: null },
          { at: 100 * HOUR, remaining: 70 },
        ],
        projected: [
          { at: 100 * HOUR, remaining: 70 },
          { at: 200 * HOUR, remaining: 20 },
          { at: 200 * HOUR, remaining: 100 },
          { at: 268 * HOUR, remaining: expect.closeTo(32) },
        ],
      },
      expect.objectContaining({ id: "codex", remaining: 50, projected: [] }),
      expect.objectContaining({ id: "xai", windowMinutes: null, remaining: null, recorded: [] }),
    ]);
    expect(snapshot.usage?.data).toEqual({
      days: ["2026-12-26", "2026-12-27"],
      families: [
        { id: "Claude", label: "Claude", tokens: [5, 15], cost: [0, 0] },
        { id: "GPT", label: "GPT", tokens: [10, 0], cost: [0, 0] },
      ],
      totalTokens: 30,
      totalCost: null,
    });
    expect(snapshot.status?.data).toEqual({
      services: [
        { id: "deployment/apps/broken", label: "broken", group: "apps", up: false },
        { id: "statefulset/apps/db", label: "db", group: "apps", up: true },
        { id: "deployment/apps/web", label: "web", group: "apps", up: true },
      ],
      machines: [
        { id: "k8s-1", label: "k8s-1", group: null, up: true },
        { id: "zed:9100", label: "zed", group: null, up: false },
      ],
    });
  }).pipe(Effect.provide(layer));
});

it.effect("keeps a failing source's last reading without touching the other source", () => {
  const { requests, failing, layer } = setup();
  return Effect.gen(function* () {
    const cards = yield* HomeCards.HomeCards;
    const first = yield* cards.read({ timeZone: "UTC" });

    failing.add("quota.test");
    yield* TestClock.adjust("59 seconds");
    expect(yield* cards.read({ timeZone: "UTC" })).toEqual(first);
    expect(requests).toHaveLength(3);

    yield* TestClock.adjust("1 second");
    const second = yield* cards.read({ timeZone: "UTC" });
    expect(second.limits).toEqual({ ...first.limits, failed: true });
    expect(second.usage).toEqual({ ...first.usage, failed: true });
    expect(second.status).toEqual({ ...first.status, readAt: 60_000 });

    failing.clear();
    yield* TestClock.adjust("15 seconds");
    const third = yield* cards.read({ timeZone: "UTC" });
    expect(third.limits).toEqual({ ...first.limits, readAt: 75_000 });
  }).pipe(Effect.provide(layer));
});

it.effect("never answers for a changed URL with the old source's data", () => {
  const { failing, layer } = setup();
  return Effect.gen(function* () {
    const cards = yield* HomeCards.HomeCards;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* cards.read({ timeZone: "UTC" });

    failing.add("other.test");
    yield* settings.updateSettings({
      homeCards: { quotaUrl: "https://other.test", prometheusUrl: "" },
    });
    const unread = { data: null, readAt: null, failed: true };
    expect(yield* cards.read({ timeZone: "UTC" })).toEqual({
      limits: unread,
      usage: unread,
      status: null,
    });
  }).pipe(Effect.provide(layer));
});

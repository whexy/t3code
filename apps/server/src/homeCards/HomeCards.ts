import type {
  HomeCardsReadInput,
  HomeCardsSnapshot,
  HomeLimitPool,
  HomeLimits,
  HomeStatus,
  HomeStatusTarget,
  HomeUsage,
} from "@t3tools/contracts/homeCards";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as Settings from "../serverSettings.ts";

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_KEYS_PER_SECTION = 16;
const QUARTER_HOUR_MS = 15 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const NullableNumber = Schema.NullOr(Schema.Number);

const QuotaResponse = Schema.Struct({
  now: Schema.Number,
  from: Schema.Number,
  until: Schema.Number,
  providers: Schema.Array(
    Schema.Struct({
      provider: Schema.String,
      label: Schema.optional(Schema.String),
      // Null, with every field below absent, while no account of the provider has a reading.
      window: Schema.optional(Schema.NullOr(Schema.Struct({ minutes: Schema.Number }))),
      account_count: Schema.optional(Schema.Number),
      capacity: Schema.optional(Schema.Number),
      remaining: Schema.optional(NullableNumber),
      pool_empty_at: Schema.optional(NullableNumber),
      next_reset: Schema.optional(
        Schema.NullOr(Schema.Struct({ at: Schema.Number, gain: Schema.Number })),
      ),
      recorded: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            times: Schema.Array(Schema.Number),
            pool: Schema.Array(NullableNumber),
          }),
        ),
      ),
      projected: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            times: Schema.Array(Schema.Number),
            pool: Schema.Array(Schema.Number),
          }),
        ),
      ),
    }),
  ),
});

const UsageResponse = Schema.Struct({
  pricing: Schema.optional(Schema.Struct({ enabled: Schema.Boolean })),
  totals: Schema.Struct({ processed: Schema.Number, cost: Schema.optional(Schema.Number) }),
  groups: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      label: Schema.String,
      series_tokens: Schema.Array(Schema.Number),
      series_cost: Schema.optional(Schema.Array(Schema.Number)),
    }),
  ),
  points: Schema.Array(Schema.Struct({ point: Schema.String })),
});

const PrometheusResponse = Schema.Struct({
  status: Schema.Literal("success"),
  data: Schema.Struct({
    resultType: Schema.Literal("vector"),
    result: Schema.Array(
      Schema.Struct({
        metric: Schema.Record(Schema.String, Schema.String),
        value: Schema.Tuple([Schema.Number, Schema.String]),
      }),
    ),
  }),
});

const WORKLOADS = [
  {
    kind: "deployment",
    wanted: "kube_deployment_spec_replicas",
    ready: "kube_deployment_status_replicas_available",
  },
  {
    kind: "statefulset",
    wanted: "kube_statefulset_replicas",
    ready: "kube_statefulset_status_replicas_ready",
  },
] as const;

const STATUS_QUERY = `{__name__=~"${WORKLOADS.flatMap(({ wanted, ready }) => [wanted, ready]).join("|")}"} or up{job="node"}`;

const zip = <A>(times: ReadonlyArray<number>, values: ReadonlyArray<A>) =>
  times
    .slice(0, values.length)
    .map((at, index) => ({ at, remaining: values[index] as (typeof values)[number] }));

function clipProjection(
  points: HomeLimitPool["projected"],
  until: number,
): HomeLimitPool["projected"] {
  const end = points.findIndex((point) => point.at > until);
  if (end === -1) return points;
  const kept = points.slice(0, end);
  const before = kept.at(-1);
  const after = points[end];
  if (!before || !after || before.at === until) return kept;
  const share = (until - before.at) / (after.at - before.at);
  return [
    ...kept,
    { at: until, remaining: before.remaining + share * (after.remaining - before.remaining) },
  ];
}

const toLimits = (response: typeof QuotaResponse.Type): HomeLimits => ({
  now: response.now,
  from: response.from,
  until: response.until,
  pools: response.providers.map((pool) => ({
    id: pool.provider,
    label: pool.label ?? pool.provider,
    windowMinutes: pool.window?.minutes ?? null,
    accountCount: pool.account_count ?? 0,
    capacity: pool.capacity ?? 0,
    remaining: pool.remaining ?? null,
    emptyAt: pool.pool_empty_at ?? null,
    nextReset: pool.next_reset ?? null,
    recorded: pool.recorded ? zip(pool.recorded.times, pool.recorded.pool) : [],
    projected: pool.projected
      ? clipProjection(zip(pool.projected.times, pool.projected.pool), response.until)
      : [],
  })),
});

function toUsage(response: typeof UsageResponse.Type): HomeUsage {
  const start = Math.max(
    0,
    response.points.findIndex((_, day) =>
      response.groups.some((group) => (group.series_tokens[day] ?? 0) > 0),
    ),
  );
  const days = response.points.slice(start).map((point) => point.point);
  const perDay = (series: ReadonlyArray<number> | undefined) =>
    days.map((_, day) => series?.[start + day] ?? 0);
  return {
    days,
    families: response.groups.map((group) => ({
      id: group.key,
      label: group.label,
      tokens: perDay(group.series_tokens),
      cost: perDay(group.series_cost),
    })),
    totalTokens: response.totals.processed,
    totalCost: response.pricing?.enabled ? (response.totals.cost ?? null) : null,
  };
}

function toStatus(response: typeof PrometheusResponse.Type): HomeStatus {
  const samples = response.data.result.map(({ metric, value }) => ({
    metric,
    value: Number(value[1]),
  }));
  // Several scrapes can report one target, so any healthy one counts.
  const collect = (targets: ReadonlyArray<HomeStatusTarget>) => {
    const byId = new Map<string, HomeStatusTarget>();
    for (const target of targets) {
      if (!byId.get(target.id)?.up) byId.set(target.id, target);
    }
    return [...byId.values()].toSorted(
      (left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id),
    );
  };
  const services = WORKLOADS.flatMap(({ kind, wanted, ready }) => {
    const idOf = (metric: Readonly<Record<string, string>>) =>
      `${kind}/${metric.namespace ?? ""}/${metric[kind] ?? ""}`;
    const running = new Set(
      samples
        .filter((sample) => sample.metric.__name__ === ready && sample.value >= 1)
        .map((sample) => idOf(sample.metric)),
    );
    return samples
      .filter((sample) => sample.metric.__name__ === wanted && sample.value > 0)
      .map(({ metric }) => ({
        id: idOf(metric),
        label: metric[kind] ?? "",
        group: metric.namespace ?? null,
        up: running.has(idOf(metric)),
      }));
  });
  const machines = samples
    .filter((sample) => sample.metric.__name__ === "up")
    .map(({ metric, value }) => {
      const id = metric.instance ?? "";
      return { id, label: id.replace(/^([^:]+|\[.+\]):\d+$/, "$1"), group: null, up: value === 1 };
    });
  return { services: collect(services), machines: collect(machines) };
}

/** The zone's canonical name, since the quota service knows named zones but not bare offsets. */
function usableTimeZone(timeZone: string): string {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
    return /^[+-]/.test(name) ? "UTC" : name;
  } catch {
    return "UTC";
  }
}

function endpoint(base: string, path: string, query: Readonly<Record<string, string>>): URL {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${path}`;
  url.search = new URLSearchParams(query).toString();
  return url;
}

export class HomeCards extends Context.Service<
  HomeCards,
  { readonly read: (input: HomeCardsReadInput) => Effect.Effect<HomeCardsSnapshot> }
>()("t3/homeCards/HomeCards") {}

interface SectionReading<A> {
  readonly data: A | null;
  readonly readAt: number | null;
  readonly failed: boolean;
}

/** Reads a section on demand. The key names the source, so one source never answers for another. */
const makeSection = Effect.fn("HomeCards.makeSection")(function* <
  A,
  E extends { readonly _tag: string },
>(name: string, fetch: (url: string, timeZone: string) => Effect.Effect<A, E>) {
  const lastGood = new Map<string, SectionReading<A>>();
  const cache = yield* Cache.makeWith(
    Effect.fn("HomeCards.readSection")(function* (key: string) {
      const [url = "", timeZone = ""] = key.split("\n");
      const { protocol, host } = new URL(url);
      yield* Effect.annotateCurrentSpan({ section: name, source: `${protocol}//${host}` });
      const result = yield* fetch(url, timeZone).pipe(Effect.result);
      if (result._tag === "Failure") {
        yield* Effect.logDebug("home cards source read failed", {
          section: name,
          source: `${protocol}//${host}`,
          reason: result.failure._tag,
        });
        return {
          ...(lastGood.get(key) ?? { data: null, readAt: null }),
          failed: true,
        } satisfies SectionReading<A>;
      }
      const reading: SectionReading<A> = {
        data: result.success,
        readAt: yield* Clock.currentTimeMillis,
        failed: false,
      };
      lastGood.delete(key);
      lastGood.set(key, reading);
      for (const oldest of lastGood.keys()) {
        if (lastGood.size <= MAX_KEYS_PER_SECTION) break;
        lastGood.delete(oldest);
      }
      return reading;
    }),
    {
      capacity: MAX_KEYS_PER_SECTION,
      timeToLive: (exit) =>
        Exit.isSuccess(exit) && !exit.value.failed ? "60 seconds" : "15 seconds",
    },
  );
  return (url: string, timeZone = "") =>
    url === "" ? Effect.succeed(null) : Cache.get(cache, `${url}\n${timeZone}`);
});

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const settingsService = yield* Settings.ServerSettingsService;

  const getJson = Effect.fn("HomeCards.getJson")(
    function* <S extends Schema.ConstraintDecoder<unknown>>(schema: S, url: URL) {
      const response = yield* http
        .execute(
          HttpClientRequest.get(url).pipe(
            HttpClientRequest.setHeader("Accept", "application/json"),
          ),
        )
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      let bytes = 0;
      const text = yield* response.stream.pipe(
        Stream.mapEffect((chunk) => {
          bytes += chunk.byteLength;
          return bytes > MAX_BODY_BYTES
            ? Effect.fail(
                new HttpClientError.DecodeError({
                  request: response.request,
                  response,
                  description: "Home cards response exceeds 4 MiB.",
                }),
              )
            : Effect.succeed(chunk);
        }),
        Stream.decodeText(),
        Stream.runFold(
          () => "",
          (body, chunk) => body + chunk,
        ),
      );
      return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(text);
    },
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    // Client spans record the full URL, whose path may be private.
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.timeout("10 seconds"),
  );

  const limits = yield* makeSection("limits", (url) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const from = Math.floor(now / QUARTER_HOUR_MS) * QUARTER_HOUR_MS - 3 * DAY_MS;
      const iso = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));
      return toLimits(
        yield* getJson(
          QuotaResponse,
          endpoint(url, "/api/usage/quota", {
            step: "3h",
            from: iso(from),
            until: iso(from + 10 * DAY_MS),
          }),
        ),
      );
    }),
  );
  const usage = yield* makeSection("usage", (url, timeZone) =>
    getJson(
      UsageResponse,
      endpoint(url, "/api/usage", { range: "30d", group: "family", tz: timeZone }),
    ).pipe(Effect.map(toUsage)),
  );
  const status = yield* makeSection("status", (url) =>
    getJson(PrometheusResponse, endpoint(url, "/api/v1/query", { query: STATUS_QUERY })).pipe(
      Effect.map(toStatus),
    ),
  );

  const read = Effect.fn("HomeCards.read")(function* (input: HomeCardsReadInput) {
    const { quotaUrl, prometheusUrl } = yield* settingsService.getSettings.pipe(
      Effect.map((settings) => settings.homeCards),
      Effect.orElseSucceed(() => ({ quotaUrl: "", prometheusUrl: "" })),
    );
    return yield* Effect.all(
      {
        limits: limits(quotaUrl),
        usage: usage(quotaUrl, usableTimeZone(input.timeZone)),
        status: status(prometheusUrl),
      },
      { concurrency: "unbounded" },
    );
  });

  return HomeCards.of({ read });
});

export const layer = Layer.effect(HomeCards, make);

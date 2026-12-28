import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";

// The fork's usage and status cards on the new-thread page. The server reads an AI Quota service
// and a Prometheus server, because neither answers cross-origin browser requests.

export const HOME_CARDS_WS_METHODS = {
  homeCardsRead: "homeCards.read",
} as const;

/** An http(s) base URL without credentials, query or fragment; empty means unset. */
export const HomeCardsUrl = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((value) => {
    if (value === "") return true;
    try {
      const url = new URL(value);
      if (
        /^https?:$/.test(url.protocol) &&
        !url.username &&
        !url.password &&
        !/[\s?#]/.test(value)
      ) {
        return true;
      }
    } catch {}
    return "Enter a full http(s) URL without credentials, such as https://example.com.";
  }),
);

const HomeCardsIds = Schema.Array(Schema.String.check(Schema.isMaxLength(512))).check(
  Schema.isMaxLength(500),
);

export const HomeCardsSettings = Schema.Struct({
  /** Origin of the AI Quota service; the server adds `/api/usage` and `/api/usage/quota`. */
  quotaUrl: HomeCardsUrl.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Origin of the Prometheus server; the server adds `/api/v1/query`. */
  prometheusUrl: HomeCardsUrl.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Whether the tokens and cost card shows. */
  usage: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** `HomeLimitPool.id` of each limit card, in the order they show. */
  limits: HomeCardsIds.pipe(
    Schema.withDecodingDefault(Effect.succeed(["claude", "codex"] as readonly string[])),
  ),
  /** `HomeStatusTarget.id` of the services on the status card. */
  services: HomeCardsIds.pipe(Schema.withDecodingDefault(Effect.succeed([] as readonly string[]))),
  /** `HomeStatusTarget.id` of the machines on the status card. */
  machines: HomeCardsIds.pipe(Schema.withDecodingDefault(Effect.succeed([] as readonly string[]))),
});
export type HomeCardsSettings = typeof HomeCardsSettings.Type;

export const HomeCardsSettingsPatch = Schema.Struct({
  quotaUrl: Schema.optionalKey(HomeCardsUrl),
  prometheusUrl: Schema.optionalKey(HomeCardsUrl),
  usage: Schema.optionalKey(Schema.Boolean),
  limits: Schema.optionalKey(HomeCardsIds),
  services: Schema.optionalKey(HomeCardsIds),
  machines: Schema.optionalKey(HomeCardsIds),
});

/** Times are Unix milliseconds; amounts are percentage points, 100 per account. */
export const HomeLimitPool = Schema.Struct({
  /** The provider id the quota service uses, such as `claude`, `codex` or `xai`. */
  id: Schema.String,
  label: Schema.String,
  windowMinutes: Schema.NullOr(Schema.Number),
  accountCount: Schema.Number,
  capacity: Schema.Number,
  /** Null when no account reported a reading. */
  remaining: Schema.NullOr(Schema.Number),
  /** When the projection runs dry; null when it lasts past the horizon or is unknown. */
  emptyAt: Schema.NullOr(Schema.Number),
  nextReset: Schema.NullOr(Schema.Struct({ at: Schema.Number, gain: Schema.Number })),
  /** Each value holds until the next point; null is a gap in the readings. */
  recorded: Schema.Array(
    Schema.Struct({ at: Schema.Number, remaining: Schema.NullOr(Schema.Number) }),
  ),
  /** Linear between points. A reset repeats its instant. Empty when the burn rate is unknown. */
  projected: Schema.Array(Schema.Struct({ at: Schema.Number, remaining: Schema.Number })),
});
export type HomeLimitPool = typeof HomeLimitPool.Type;

export const HomeLimits = Schema.Struct({
  now: Schema.Number,
  from: Schema.Number,
  until: Schema.Number,
  /** Every pool the service reports, chosen or not, so settings can list them. */
  pools: Schema.Array(HomeLimitPool),
});
export type HomeLimits = typeof HomeLimits.Type;

export const HomeUsage = Schema.Struct({
  /** `YYYY-MM-DD` in the requested time zone, oldest first. */
  days: Schema.Array(Schema.String),
  /** Model families, most tokens first; the arrays line up with `days`. */
  families: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      tokens: Schema.Array(Schema.Number),
      cost: Schema.Array(Schema.Number),
    }),
  ),
  totalTokens: Schema.Number,
  /** Estimated USD; null when the service has no prices. */
  totalCost: Schema.NullOr(Schema.Number),
});
export type HomeUsage = typeof HomeUsage.Type;

export const HomeStatusTarget = Schema.Struct({
  /** Stable across reads: `deployment/<namespace>/<name>` or the machine's scrape instance. */
  id: Schema.String,
  label: Schema.String,
  /** A service's namespace, which tells same-named services apart. */
  group: Schema.NullOr(Schema.String),
  up: Schema.Boolean,
});
export type HomeStatusTarget = typeof HomeStatusTarget.Type;

export const HomeStatus = Schema.Struct({
  /** Everything discovered, chosen or not, so settings can list it. */
  services: Schema.Array(HomeStatusTarget),
  machines: Schema.Array(HomeStatusTarget),
});
export type HomeStatus = typeof HomeStatus.Type;

const section = <S extends Schema.Top>(data: S) =>
  Schema.Struct({
    /** The last good reading; null before the first one. */
    data: Schema.NullOr(data),
    readAt: Schema.NullOr(Schema.Number),
    /** The latest read failed, so `data` may be old. */
    failed: Schema.Boolean,
  });

export const HomeCardsSnapshot = Schema.Struct({
  /** A section is null while its source URL is unset. */
  limits: Schema.NullOr(section(HomeLimits)),
  usage: Schema.NullOr(section(HomeUsage)),
  status: Schema.NullOr(section(HomeStatus)),
});
export type HomeCardsSnapshot = typeof HomeCardsSnapshot.Type;

export const HomeCardsReadInput = Schema.Struct({
  /** IANA zone that the usage days are counted in. */
  timeZone: Schema.String.check(Schema.isMaxLength(64)),
});
export type HomeCardsReadInput = typeof HomeCardsReadInput.Type;

const WsHomeCardsReadRpc = Rpc.make(HOME_CARDS_WS_METHODS.homeCardsRead, {
  payload: HomeCardsReadInput,
  success: HomeCardsSnapshot,
  error: EnvironmentAuthorizationError,
});

export const HOME_CARDS_RPCS = [WsHomeCardsReadRpc] as const;

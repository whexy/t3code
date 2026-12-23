import {
  type AuthCreatePairingCredentialInput,
  type AuthGrantScopes,
  type AuthPairingCredentialResult,
  type AuthSessionState,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { readPairingAppLink, resolveRemotePairingTarget } from "@t3tools/shared/remote";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as HttpClient from "effect/http/HttpClient";
import { mSource, msg, part, plural, type M } from "gt-i18n";

import { fetchRemoteSessionState } from "../authorization/remote.ts";
import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";
import { environmentEndpointUrl } from "../environment/endpoint.ts";
import {
  detailFromError,
  type MarkedText,
  resolveMarkedText,
  translatableDetail,
} from "../errors/translatable.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiGroupClient,
  type RemoteEnvironmentRequestError,
} from "../rpc/http.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";
import { fetchEnvironmentSessionState } from "../state/session.ts";
import { BearerConnectionProfile, type ConnectionCatalogEntry } from "./catalog.ts";
import { mapRemoteEnvironmentError } from "./errors.ts";
import type { PreparedConnection } from "./model.ts";
import * as ConnectionOnboarding from "./onboarding.ts";
import * as EnvironmentRegistry from "./registry.ts";
import { connectionRoutes } from "./routes.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";

const REQUEST_TIMEOUT_MS = 10_000;
const MINT_CONNECT_WAIT = "5 seconds";

const APP_LINK = "t3code://pair";
const PAIRING_URL_PARAM = "pairingUrl";
const PART_PARAM = "part";
const PARTS_PARAM = "parts";
const BUNDLE_PARAM = "bundle";
// About a version 14 QR code at low error correction, which a phone reads off a laptop screen.
export const MAX_QR_LINK_LENGTH = 450;

/**
 * One `t3code://pair` link for many hosts. It repeats the single-host link's parameter, so a
 * client that reads only one pairing URL still pairs with the first host.
 */
export function buildPairingBundleLink(pairingUrls: ReadonlyArray<string>): string {
  return `${APP_LINK}?${new URLSearchParams(pairingUrls.map((url) => [PAIRING_URL_PARAM, url]))}`;
}

/**
 * Splits the hosts across as few links as keep each under `maxLength`, so no QR code gets too
 * dense to scan. Each link of several names its place, so the scanner can ask for the next one.
 */
export function buildPairingBundleCodes(
  pairingUrls: ReadonlyArray<string>,
  bundleId: string,
  maxLength = MAX_QR_LINK_LENGTH,
): ReadonlyArray<string> {
  const groups: Array<Array<string>> = [];
  for (const url of pairingUrls) {
    const last = groups.at(-1);
    const partParams = `&${PART_PARAM}=99&${PARTS_PARAM}=99&${BUNDLE_PARAM}=${bundleId}`;
    if (
      last !== undefined &&
      buildPairingBundleLink([...last, url]).length + partParams.length <= maxLength
    ) {
      last.push(url);
    } else {
      groups.push([url]);
    }
  }
  if (groups.length <= 1) return groups.map(buildPairingBundleLink);
  return groups.map((group, index) => {
    const link = new URL(buildPairingBundleLink(group));
    link.searchParams.set(PART_PARAM, String(index + 1));
    link.searchParams.set(PARTS_PARAM, String(groups.length));
    link.searchParams.set(BUNDLE_PARAM, bundleId);
    return link.toString();
  });
}

/**
 * Which code of several a `t3code://pair` link is, or null when it stands alone. `bundle` is the
 * same on every code from one mint, so codes from different mints are never mixed up.
 */
export function readPairingBundlePart(
  value: string,
): { readonly bundle: string; readonly part: number; readonly parts: number } | null {
  if (readPairingBundle(value) === null) return null;
  const params = new URL(value.trim()).searchParams;
  const bundle = params.get(BUNDLE_PARAM) ?? "";
  const part = Number(params.get(PART_PARAM));
  const parts = Number(params.get(PARTS_PARAM));
  return bundle !== "" &&
    Number.isInteger(part) &&
    Number.isInteger(parts) &&
    part >= 1 &&
    part <= parts &&
    parts > 1
    ? { bundle, part, parts }
    : null;
}

/**
 * The pairing URL inside a `t3code://pair` link for one host, so it pairs the ordinary way (as a
 * route too). Any other value comes back unchanged.
 */
export function unwrapSingleHostLink(value: string): string {
  const pairingUrls = readPairingBundle(value);
  return pairingUrls?.length === 1 && readPairingBundlePart(value) === null
    ? pairingUrls[0]!
    : value;
}

/** Every pairing URL in a `t3code://pair` link, or null when the value is not one. */
export function readPairingBundle(value: string): ReadonlyArray<string> | null {
  const trimmed = value.trim();
  if (readPairingAppLink(trimmed) === null) return null;
  const urls = new URL(trimmed).searchParams
    .getAll(PAIRING_URL_PARAM)
    .map((url) => url.trim())
    .filter((url) => url.length > 0);
  return urls.length > 0 ? [...new Set(urls)] : null;
}

const isBearerProfile = Schema.is(BearerConnectionProfile);

/** The address the user paired with. A learned route is one the new device learns by itself. */
function pairedHttpBaseUrl(entry: ConnectionCatalogEntry): string | null {
  for (const route of connectionRoutes(entry)) {
    const profile = Option.getOrUndefined(route.profile);
    if (isBearerProfile(profile) && profile.learned !== true && profile.authorization === undefined)
      return profile.httpBaseUrl;
  }
  return null;
}

/** Adds the address to labels that more than one host shares, so each row names one host. */
export function withDistinctLabels<T extends { readonly label: string }>(
  items: ReadonlyArray<{ readonly item: T; readonly address: string | null }>,
): Array<T> {
  const counts = new Map<string, number>();
  for (const { item } of items) counts.set(item.label, (counts.get(item.label) ?? 0) + 1);
  return items.map(({ item, address }) =>
    (counts.get(item.label) ?? 0) > 1 && address !== null
      ? { ...item, label: `${item.label} (${address})` }
      : item,
  );
}

const hostOf = (httpBaseUrl: string | null) =>
  httpBaseUrl === null || !URL.canParse(httpBaseUrl) ? null : new URL(httpBaseUrl).host;

/** The two requests a host answers to mint a pairing link, sent with one session there. */
interface HostSession<R> {
  readonly state: Effect.Effect<AuthSessionState, RemoteEnvironmentRequestError, R>;
  readonly issue: (
    payload: AuthCreatePairingCredentialInput,
  ) => Effect.Effect<AuthPairingCredentialResult, RemoteEnvironmentRequestError, R>;
}

const bearerHostSession = (input: {
  readonly httpBaseUrl: string;
  readonly bearerToken: string;
}): HostSession<HttpClient.HttpClient> => ({
  state: fetchRemoteSessionState(input),
  issue: Effect.fnUntraced(function* (payload) {
    const client = yield* makeEnvironmentHttpApiGroupClient(input.httpBaseUrl, "auth");
    return yield* executeEnvironmentHttpRequest(
      environmentEndpointUrl(input.httpBaseUrl, "/api/auth/pairing-token"),
      REQUEST_TIMEOUT_MS,
      client.pairingCredential({
        headers: { authorization: `Bearer ${input.bearerToken}` },
        payload,
      }),
    );
  }),
});

/** Whatever session this client paired with: a bearer token, or a DPoP key that renews itself. */
const preparedHostSession = Effect.fnUntraced(function* (prepared: PreparedConnection) {
  const auth = {
    prepared,
    signer: yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
    remoteAuthorization: yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    ),
  };
  return {
    state: fetchEnvironmentSessionState(auth),
    issue: (payload) =>
      executeAuthenticatedEnvironmentHttpRequest({
        ...auth,
        group: "auth",
        method: "POST",
        url: (urls) => urls.pairingCredential(),
        timeoutMs: REQUEST_TIMEOUT_MS,
        request: ({ client, headers }) => client.pairingCredential({ headers, payload }),
      }),
  } satisfies HostSession<HttpClient.HttpClient>;
});

/**
 * Delegates `scopes`. When they cover this build's whole standard set, the host's own standard set
 * is asked for first: a host newer than this client may grant scopes this build cannot name, and
 * listing only the known ones would narrow the new session for good. A refusal falls back to the list.
 */
const issueWithScopes = <R>(session: HostSession<R>, scopes: AuthGrantScopes) => {
  const explicit = session.issue(scopes.length === 0 ? {} : { scopes });
  return AuthStandardClientScopes.every((scope) => scopes.includes(scope))
    ? session.issue({}).pipe(Effect.catch(() => explicit))
    : explicit;
};

function pairingUrl(httpBaseUrl: string, credential: string): string {
  const url = new URL("/pair", httpBaseUrl);
  url.hash = new URLSearchParams([["token", credential]]).toString();
  return url.toString();
}

/**
 * Mints a one-time pairing link naming `pairingBaseUrl`, delegating what the session holds of the
 * standard set (an older session may lack scopes added since).
 */
const mintWithSession = Effect.fnUntraced(function* <R>(
  session: HostSession<R>,
  pairingBaseUrl: string,
) {
  const state = yield* session.state;
  const held = new Set(state.permissions ?? state.scopes ?? []);
  const issued = yield* issueWithScopes(
    session,
    AuthStandardClientScopes.filter((scope) => held.has(scope)),
  );
  return {
    pairingUrl: pairingUrl(pairingBaseUrl, issued.credential),
    expiresAtEpochMs: issued.expiresAt.epochMilliseconds,
  };
});

/**
 * Mints a one-time pairing link on one host with a bearer token. `pairingBaseUrl` is the address
 * the link should name when it differs from the one the request goes to.
 */
export const mintHostPairingUrl = Effect.fn("clientRuntime.fleetPairing.mintHostPairingUrl")(
  function* (input: {
    readonly httpBaseUrl: string;
    readonly bearerToken: string;
    readonly pairingBaseUrl?: string;
  }) {
    return yield* mintWithSession(
      bearerHostSession(input),
      input.pairingBaseUrl ?? input.httpBaseUrl,
    );
  },
);

/** The same, with this client's own session on a connected host, whichever kind it is. */
export const mintPreparedHostPairingUrl = Effect.fn(
  "clientRuntime.fleetPairing.mintPreparedHostPairingUrl",
)(function* (prepared: PreparedConnection, pairingBaseUrl: string) {
  return yield* mintWithSession(yield* preparedHostSession(prepared), pairingBaseUrl);
});

/**
 * Whether this client holds an authenticated session with the host, waiting up to `wait` for one
 * still connecting. A prepared connection is not enough: it exists while an attempt with an expired
 * token is still failing.
 */
const isConnected = Effect.fn("clientRuntime.fleetPairing.isConnected")(function* (
  environmentId: EnvironmentId,
  wait: Duration.Input,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  return yield* registry
    .run(
      environmentId,
      EnvironmentSupervisor.EnvironmentSupervisor.pipe(
        Effect.flatMap((supervisor) =>
          SubscriptionRef.changes(supervisor.session).pipe(
            Stream.filter(Option.isSome),
            Stream.runHead,
            Effect.timeoutOption(wait),
            Effect.map((session) => Option.isSome(Option.flatten(session))),
          ),
        ),
      ),
    )
    .pipe(Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.succeed(false) }));
});

/** With `wait`, a host still connecting (say, just after launch) gets that long to come up. */
const livePrepared = Effect.fn("clientRuntime.fleetPairing.livePrepared")(function* (
  environmentId: EnvironmentId,
  wait?: Duration.Input,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  return yield* registry
    .run(
      environmentId,
      EnvironmentSupervisor.EnvironmentSupervisor.pipe(
        Effect.flatMap((supervisor) =>
          wait === undefined
            ? SubscriptionRef.get(supervisor.prepared)
            : SubscriptionRef.changes(supervisor.prepared).pipe(
                Stream.filter(Option.isSome),
                Stream.runHead,
                Effect.map(Option.flatten),
                Effect.timeoutOption(wait),
                Effect.map(Option.flatten),
              ),
        ),
      ),
    )
    .pipe(Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.succeedNone }));
});

/** Why a host was left out: English, with its marked text when it has one. */
interface FleetDetail {
  readonly detail: string;
  readonly i18nMessage?: MarkedText;
}

/** A left-out or failed host's reason in the active language. */
export const fleetDetailText = (reason: FleetDetail, resolve: M = mSource) =>
  reason.i18nMessage === undefined ? reason.detail : resolveMarkedText(reason.i18nMessage, resolve);

export type FleetHostPairing =
  | {
      readonly _tag: "Minted";
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly pairingUrl: string;
      readonly expiresAtEpochMs: number;
    }
  | ({
      readonly _tag: "Unavailable";
      readonly environmentId: EnvironmentId;
      readonly label: string;
    } & FleetDetail);

export interface FleetPairing {
  /** Every minted host in one link, for copying. Null when no host minted a link. */
  readonly link: string | null;
  /** The same hosts split into links that each fit a scannable QR code; shown one at a time. */
  readonly codes: ReadonlyArray<string>;
  /** The earliest expiry among the minted links. */
  readonly expiresAtEpochMs: number | null;
  readonly hosts: ReadonlyArray<FleetHostPairing>;
}

/**
 * Mints a one-time pairing link on every saved host this client is connected to directly, and
 * bundles them into one link another device can redeem.
 */
export const mintFleetPairing = Effect.fn("clientRuntime.fleetPairing.mint")(function* () {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const entries = [...(yield* SubscriptionRef.get(registry.entries)).values()].filter(
    (entry) => entry.target._tag === "BearerConnectionTarget",
  );
  const hosts = yield* Effect.forEach(
    entries,
    Effect.fnUntraced(function* (entry): Effect.fn.Return<
      FleetHostPairing,
      never,
      HttpClient.HttpClient | EnvironmentRegistry.EnvironmentRegistry
    > {
      const environmentId = entry.target.environmentId;
      const label = entry.target.label;
      const prepared = Option.getOrUndefined(
        yield* livePrepared(environmentId, entry.enabled ? MINT_CONNECT_WAIT : undefined),
      );
      if (prepared === undefined) {
        return {
          _tag: "Unavailable",
          environmentId,
          label,
          ...translatableDetail(entry.enabled ? msg("Not connected") : msg("Turned off")),
        };
      }
      return yield* mintPreparedHostPairingUrl(
        prepared,
        pairedHttpBaseUrl(entry) ?? prepared.httpBaseUrl,
      ).pipe(
        Effect.map((minted): FleetHostPairing => ({
          _tag: "Minted",
          environmentId,
          label,
          ...minted,
        })),
        Effect.catch((error) =>
          Effect.succeed<FleetHostPairing>({
            _tag: "Unavailable",
            environmentId,
            label,
            ...detailFromError(mapRemoteEnvironmentError(error)),
          }),
        ),
      );
    }),
    { concurrency: "unbounded" },
  );
  const minted = hosts.flatMap((host) => (host._tag === "Minted" ? [host] : []));
  const pairingUrls = minted.map((host) => host.pairingUrl);
  return {
    link: minted.length === 0 ? null : buildPairingBundleLink(pairingUrls),
    codes: buildPairingBundleCodes(pairingUrls, Math.abs(yield* Random.nextInt).toString(36)),
    expiresAtEpochMs:
      minted.length === 0 ? null : Math.min(...minted.map((host) => host.expiresAtEpochMs)),
    hosts: withDistinctLabels(
      hosts.map((item, index) => ({ item, address: hostOf(pairedHttpBaseUrl(entries[index]!)) })),
    ).sort((a, b) => a.label.localeCompare(b.label)),
  } satisfies FleetPairing;
});

export type FleetRedeemResult =
  | { readonly _tag: "Paired"; readonly label: string; readonly environmentId: EnvironmentId }
  | {
      readonly _tag: "AlreadyPaired";
      readonly label: string;
      readonly environmentId: EnvironmentId;
    }
  | ({ readonly _tag: "Failed"; readonly label: string } & FleetDetail);

export interface FleetRedeemSummary {
  readonly outcome: "paired" | "partial" | "failed";
  readonly title: string;
  readonly paired: ReadonlyArray<string>;
  /** One "label: reason." line per host that failed. */
  readonly failures: ReadonlyArray<string>;
  /** "Already paired: …" when any host was, else null. */
  readonly alreadyNote: string | null;
  /** `failures` then `alreadyNote`, for surfaces that show them together. */
  readonly details: ReadonlyArray<string>;
}

const failureLine = (label: string, detail: string, resolve: M) => {
  const reason = detail.trim();
  return /[.!?。！？]$/u.test(reason)
    ? resolve(msg({ context: "host name, then why it failed" })`${{ label }}: ${{ reason }}`)
    : resolve(msg({ context: "host name, then why it failed" })`${{ label }}: ${{ reason }}.`);
};

export function summarizeFleetRedeem(
  results: ReadonlyArray<FleetRedeemResult>,
  resolve: M = mSource,
): FleetRedeemSummary {
  const paired = results.flatMap((result) => (result._tag === "Paired" ? [result.label] : []));
  const already = results.flatMap((result) =>
    result._tag === "AlreadyPaired" ? [result.label] : [],
  );
  const failed = results.flatMap((result) => (result._tag === "Failed" ? [result] : []));
  const failures = failed.map((result) =>
    failureLine(result.label, fleetDetailText(result, resolve), resolve),
  );
  // With nothing paired or failed, the title already says every host was already paired.
  const alreadyNote =
    already.length > 0 && (paired.length > 0 || failed.length > 0)
      ? resolve(msg`Already paired: ${{ environments: already.join(", ") }}.`)
      : null;
  const attempted = results.length - already.length;
  const outcome =
    failed.length === 0 ? "paired" : paired.length + already.length === 0 ? "failed" : "partial";
  const only = results.length === 1 ? results[0] : undefined;
  const title =
    only !== undefined
      ? only._tag === "Paired"
        ? resolve(msg`Paired ${{ environment: only.label }}`)
        : only._tag === "AlreadyPaired"
          ? resolve(msg`Already paired with ${{ environment: only.label }}`)
          : resolve(msg`Could not pair ${{ environment: only.label }}`)
      : failed.length > 0
        ? paired.length === 0
          ? resolve(
              msg`${plural(
                { count: failed.length },
                {
                  one: part`Could not pair ${{ count: failed.length }} environment`,
                  other: part`Could not pair ${{ count: failed.length }} environments`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count: attempted },
                {
                  one: part`Paired ${{ paired: paired.length }} of ${{ count: attempted }} environment`,
                  other: part`Paired ${{ paired: paired.length }} of ${{ count: attempted }} environments`,
                },
              )}`,
            )
        : paired.length === 0
          ? resolve(
              msg`${plural(
                { count: already.length },
                {
                  one: part`Already paired with all ${{ count: already.length }} environment`,
                  other: part`Already paired with all ${{ count: already.length }} environments`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count: paired.length },
                {
                  one: part`Paired ${{ count: paired.length }} environment`,
                  other: part`Paired ${{ count: paired.length }} environments`,
                },
              )}`,
            );
  // A single host's title already says everything but a failure's reason.
  const single = only !== undefined;
  const shownNote = single ? null : alreadyNote;
  return {
    outcome,
    title,
    paired,
    failures,
    alreadyNote: shownNote,
    details: [...failures, ...(shownNote === null ? [] : [shownNote])],
  };
}

function pairingHttpBaseUrl(pairingUrl: string): string | null {
  try {
    return resolveRemotePairingTarget({ pairingUrl }).httpBaseUrl;
  } catch {
    return null;
  }
}

/**
 * Pairs with every host in a bundle. A host this client already reaches is left alone, its link
 * unspent. A host saved here but not reachable, say because its session expired, is paired again
 * under its saved entry instead of refusing the address.
 */
export const redeemFleetPairing = Effect.fn("clientRuntime.fleetPairing.redeem")(function* (
  pairingUrls: ReadonlyArray<string>,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const onboarding = yield* ConnectionOnboarding.ConnectionOnboarding;
  const results = yield* Effect.forEach(
    pairingUrls,
    Effect.fnUntraced(function* (url): Effect.fn.Return<
      FleetRedeemResult,
      never,
      HttpClient.HttpClient | EnvironmentRegistry.EnvironmentRegistry
    > {
      const httpBaseUrl = pairingHttpBaseUrl(url);
      const descriptor =
        httpBaseUrl === null
          ? Option.none()
          : yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl }).pipe(Effect.option);
      if (Option.isNone(descriptor)) {
        return {
          _tag: "Failed",
          label: httpBaseUrl === null ? url : new URL(httpBaseUrl).host,
          ...translatableDetail(
            httpBaseUrl === null
              ? msg("Not a pairing link")
              : msg("Could not reach this environment"),
          ),
        };
      }
      const label = descriptor.value.label;
      const saved = (yield* SubscriptionRef.get(registry.entries)).has(
        descriptor.value.environmentId,
      );
      if (saved) {
        const environmentId = descriptor.value.environmentId;
        if (yield* isConnected(environmentId, MINT_CONNECT_WAIT)) {
          return { _tag: "AlreadyPaired", label, environmentId };
        }
      }
      return yield* onboarding
        .registerPairing({
          pairingUrl: url,
          ...(saved ? { expectedEnvironmentId: descriptor.value.environmentId } : {}),
        })
        .pipe(
          Effect.map((environmentId): FleetRedeemResult => ({
            _tag: "Paired",
            label,
            environmentId,
          })),
          Effect.catch((error) =>
            Effect.succeed<FleetRedeemResult>({
              _tag: "Failed",
              label,
              ...(error._tag === "ConnectionBlockedError" && error.reason === "authentication"
                ? translatableDetail(msg("This pairing link was already used or has expired"))
                : detailFromError(error)),
            }),
          ),
        );
    }),
    { concurrency: "unbounded" },
  );
  return withDistinctLabels(
    results.map((item, index) => ({
      item,
      address: hostOf(pairingHttpBaseUrl(pairingUrls[index]!)),
    })),
  );
});

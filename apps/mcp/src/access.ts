import {
  type AuthClientPresentationMetadata,
  AuthDiagnosticsReadScope,
  type AuthGrantScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import {
  type ExecutionEnvironmentDescriptor,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import {
  bootstrapRemoteBearerSession,
  fetchRemoteSessionState,
} from "@t3tools/client-runtime/authorization";
import { orchestrationProtocolCompatibilityError } from "@t3tools/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import type { RemoteEnvironmentRequestError } from "@t3tools/client-runtime/rpc";
import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import { resolveRemotePairingTarget } from "@t3tools/shared/remote";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { Pairing, ServerRecord } from "./registry.ts";

const CHECK_TIMEOUT_MS = 5_000;

/** How the bridge appears in each server's Connections settings. */
export const CLIENT_METADATA: AuthClientPresentationMetadata = {
  surface: "cli",
  label: "T3 MCP bridge",
};

/**
 * Every permission a tool needs: reading and running threads, usage totals
 * for `get_usage`, and cloning or switching branches for `create_project` and
 * session checkouts. A server's status reports the ones its token lacks.
 */
export const BRIDGE_SCOPES: ReadonlyArray<AuthGrantScope> = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthDiagnosticsReadScope,
  AuthSourceControlWriteScope,
];

export class PairingError extends Schema.TaggedError<PairingError>()("PairingError", {
  message: Schema.String,
}) {}

const describe = (host: string, error: RemoteEnvironmentRequestError) => {
  switch (error._tag) {
    case "EnvironmentAuthInvalidError":
      return "The server rejected the pairing link. Links work once and expire after a few minutes; create a new one.";
    case "RemoteEnvironmentAuthFetchError":
    case "RemoteEnvironmentAuthTimeoutError":
      return `The bridge cannot reach ${host}.`;
    default:
      return error.message;
  }
};

/**
 * Pairs like any remote client, taking every permission the link grants: the
 * bridge's pairing links can hand a new device only what its own token holds.
 */
export const pair = Effect.fn("pair")(function* (link: string) {
  const target = yield* Effect.try({
    try: () => resolveRemotePairingTarget({ pairingUrl: link }),
    catch: (cause) =>
      new PairingError({
        message: cause instanceof Error ? cause.message : "The pairing link is invalid.",
      }),
  });
  const host = new URL(target.httpBaseUrl).host;
  const fail = (error: RemoteEnvironmentRequestError) =>
    Effect.fail(new PairingError({ message: describe(host, error) }));
  const descriptor = yield* fetchRemoteEnvironmentDescriptor({
    httpBaseUrl: target.httpBaseUrl,
  }).pipe(Effect.catch(fail));
  const incompatible = orchestrationProtocolCompatibilityError(descriptor);
  if (incompatible !== null) {
    return yield* new PairingError({ message: incompatible.detail });
  }
  const access = yield* bootstrapRemoteBearerSession({
    httpBaseUrl: target.httpBaseUrl,
    credential: target.credential,
    clientMetadata: CLIENT_METADATA,
  }).pipe(Effect.catch(fail));
  const now = yield* DateTime.now;
  return {
    environmentId: descriptor.environmentId,
    name: descriptor.label,
    url: target.httpBaseUrl,
    token: access.access_token,
    pairedAt: DateTime.formatIso(now),
    expiresAt: DateTime.formatIso(DateTime.add(now, { seconds: access.expires_in })),
  } satisfies Pairing;
});

/** A server on another orchestration protocol: it needs an update, or the bridge does. */
export type UnsupportedServer = {
  readonly status: "too_old" | "too_new";
  readonly serverVersion: string;
};

/** Whether a server speaks the orchestration protocol this bridge uses. */
export type ServerSupport =
  | { readonly status: "supported" }
  | UnsupportedServer
  | { readonly status: "unknown" };

export const isUnsupported = (result: ServerSupport | ServerHealth): result is UnsupportedServer =>
  result.status === "too_old" || result.status === "too_new";

/**
 * Reads the protocol from the descriptor every client negotiates with.
 * Servers from before negotiation omit it and speak protocol 1, as in
 * client-runtime's compatibility check.
 */
export function supportOf(descriptor: ExecutionEnvironmentDescriptor): ServerSupport {
  const protocol = descriptor.orchestrationProtocolVersion ?? 1;
  if (protocol === ORCHESTRATION_PROTOCOL_VERSION) return { status: "supported" };
  return {
    status: protocol < ORCHESTRATION_PROTOCOL_VERSION ? "too_old" : "too_new",
    serverVersion: descriptor.serverVersion,
  };
}

/**
 * Checked on every use, so an upgraded server comes back on its next call.
 * An unreachable server is "unknown", never unsupported: its own call reports why.
 */
export const support = (server: ServerRecord) =>
  fetchRemoteEnvironmentDescriptor({ httpBaseUrl: server.url, timeoutMs: CHECK_TIMEOUT_MS }).pipe(
    Effect.map(supportOf),
    Effect.orElseSucceed((): ServerSupport => ({ status: "unknown" })),
  );

export const unsupportedMessage = (
  serverId: string,
  { status, serverVersion }: UnsupportedServer,
) =>
  status === "too_old"
    ? `Server "${serverId}" is disabled automatically because its T3 Code (${serverVersion}) is too old for this bridge. Update T3 Code on that server; the bridge enables it again on the next call.`
    : `Server "${serverId}" is disabled automatically because its T3 Code (${serverVersion}) is too new for this bridge. Update the bridge to use that server again.`;

export type ServerHealth =
  | {
      readonly status: "connected";
      readonly expiresAt: string | null;
      /** Every permission the token holds, in the order T3 Code lists them. */
      readonly granted: ReadonlyArray<AuthGrantScope>;
      /** Bridge permissions the token lacks; their tools fail until a re-pair grants them. */
      readonly missing: ReadonlyArray<AuthGrantScope>;
    }
  | UnsupportedServer
  | { readonly status: "rejected" }
  | { readonly status: "unreachable"; readonly detail: string };

/** Asks the server whether it speaks the bridge's protocol, and whether the bridge's token still works. */
export const check = (server: ServerRecord) =>
  support(server).pipe(
    Effect.flatMap((supported) =>
      isUnsupported(supported) ? Effect.succeed<ServerHealth>(supported) : checkToken(server),
    ),
  );

const checkToken = (server: ServerRecord) =>
  fetchRemoteSessionState({
    httpBaseUrl: server.url,
    bearerToken: server.token,
    timeoutMs: CHECK_TIMEOUT_MS,
  }).pipe(
    Effect.map((session): ServerHealth => {
      if (!session.authenticated) return { status: "rejected" };
      const grants = (scope: AuthGrantScope) => sessionGrantsScope(session, scope);
      return {
        status: "connected",
        expiresAt: session.expiresAt === undefined ? null : DateTime.formatIso(session.expiresAt),
        granted: AUTH_SCOPE_OPTIONS.map((option) => option.scope).filter(grants),
        missing: BRIDGE_SCOPES.filter((scope) => !grants(scope)),
      };
    }),
    Effect.catch((error) =>
      Effect.succeed<ServerHealth>(
        error._tag === "EnvironmentAuthInvalidError"
          ? { status: "rejected" }
          : { status: "unreachable", detail: error.message },
      ),
    ),
  );

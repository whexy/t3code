import { fetchRemoteSessionState } from "@t3tools/client-runtime/authorization";
import { FleetPairing } from "@t3tools/client-runtime/connection";
import { environmentEndpointUrl } from "@t3tools/client-runtime/environment";
import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiGroupClient,
} from "@t3tools/client-runtime/rpc";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import { pair } from "./access.ts";
import { Registry, repairServer, type ServerRecord } from "./registry.ts";

const REQUEST_TIMEOUT_MS = 10_000;
// Renewing before the admin page and list_projects start warning (7 days) means a warning
// only shows once renewal has failed for a few days.
const RENEW_WITHIN = Duration.days(10);
const CHECK_EVERY = Duration.hours(6);
// Revoking a session closes its sockets. Tool calls started with the old token may hold one for
// ten minutes, while a worktree or a clone is prepared.
const REVOKE_AFTER = Duration.minutes(15);

/** A session cannot revoke itself, so another session of the bridge on the same server does. */
const revokeSession = Effect.fn("Renewal.revokeSession")(
  function* (server: ServerRecord, tokens: { readonly revoke: string; readonly using: string }) {
    const { sessionId } = yield* fetchRemoteSessionState({
      httpBaseUrl: server.url,
      bearerToken: tokens.revoke,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
    if (sessionId === undefined) return;
    const client = yield* makeEnvironmentHttpApiGroupClient(server.url, "auth");
    yield* executeEnvironmentHttpRequest(
      environmentEndpointUrl(server.url, "/api/auth/clients/revoke"),
      REQUEST_TIMEOUT_MS,
      client.revokeClient({
        headers: { authorization: `Bearer ${tokens.using}` },
        payload: { sessionId },
      }),
    );
  },
  (effect, server) =>
    Effect.catch(effect, (error) =>
      Effect.logWarning("Could not revoke a session the bridge no longer needs", {
        server: server.id,
        detail: error.message,
      }),
    ),
);

/**
 * Host sessions renew only when bound to a DPoP key, which the bridge does not hold. It pairs
 * itself again instead: its token mints a pairing link, and the link pairs a new session with the
 * same permissions. One of the two sessions is then revoked, so Connections lists one bridge.
 */
export const renewServer = Effect.fn("Renewal.renewServer")(function* (server: ServerRecord) {
  const registry = yield* Registry;
  const minted = yield* FleetPairing.mintHostPairingUrl({
    httpBaseUrl: server.url,
    bearerToken: server.token,
  });
  const pairing = yield* pair(minted.pairingUrl);
  yield* registry
    .update((state) => repairServer(state, server.id, pairing))
    .pipe(
      Effect.tapError(() => revokeSession(server, { revoke: pairing.token, using: server.token })),
    );
  yield* Effect.logInfo("Renewed the bridge's token", { server: server.id });
  // `ensuring` revokes at once when the bridge shuts down, which ends those calls anyway.
  yield* Effect.sleep(REVOKE_AFTER).pipe(
    Effect.ensuring(revokeSession(server, { revoke: server.token, using: pairing.token })),
  );
});

const renewDue = Effect.gen(function* () {
  const { servers } = yield* (yield* Registry).state;
  const nowMs = yield* Clock.currentTimeMillis;
  const due = servers.filter(
    (server) => Date.parse(server.expiresAt) - nowMs < Duration.toMillis(RENEW_WITHIN),
  );
  yield* Effect.forEach(
    due,
    (server) =>
      renewServer(server).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not renew the bridge's token", {
            server: server.id,
            detail: error.message,
          }),
        ),
      ),
    { concurrency: "unbounded", discard: true },
  );
});

export const layer = Layer.effectDiscard(
  renewDue.pipe(Effect.repeat(Schedule.spaced(CHECK_EVERY)), Effect.forkScoped),
);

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

/**
 * Host sessions renew only when bound to a DPoP key, which the bridge does not hold. It pairs
 * itself again instead: its token mints a pairing link, the link pairs a new session with the
 * same permissions, and the new token revokes the old session so Connections lists one bridge.
 */
export const renewServer = Effect.fn("Renewal.renewServer")(function* (server: ServerRecord) {
  const registry = yield* Registry;
  const previous = yield* fetchRemoteSessionState({
    httpBaseUrl: server.url,
    bearerToken: server.token,
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  const minted = yield* FleetPairing.mintHostPairingUrl({
    httpBaseUrl: server.url,
    bearerToken: server.token,
  });
  const pairing = yield* pair(minted.pairingUrl);
  yield* registry.update((state) => repairServer(state, server.id, pairing));
  if (previous.sessionId === undefined) return;
  const client = yield* makeEnvironmentHttpApiGroupClient(server.url, "auth");
  yield* executeEnvironmentHttpRequest(
    environmentEndpointUrl(server.url, "/api/auth/clients/revoke"),
    REQUEST_TIMEOUT_MS,
    client.revokeClient({
      headers: { authorization: `Bearer ${pairing.token}` },
      payload: { sessionId: previous.sessionId },
    }),
  ).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not revoke the bridge's previous session", {
        server: server.id,
        detail: error.message,
      }),
    ),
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
        Effect.tap(() => Effect.logInfo("Renewed the bridge's token", { server: server.id })),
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

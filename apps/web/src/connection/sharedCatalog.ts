import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { translatableDetail } from "@t3tools/client-runtime/errors";
import { ConnectionCatalogDocument } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import type { CatalogBackend } from "./storage";

const SHARED_CATALOG_FAILURE = {
  load: ({ cause }: { cause: string }) =>
    msg`Could not load the shared connection catalog: ${{ cause }}`,
  save: ({ cause }: { cause: string }) =>
    msg`Could not save the shared connection catalog: ${{ cause }}`,
};

const CONFLICT = 412;

function sharedCatalogError(operation: keyof typeof SHARED_CATALOG_FAILURE, cause: string) {
  return new ConnectionTransientError({
    reason: "remote-unavailable",
    ...translatableDetail(SHARED_CATALOG_FAILURE[operation]({ cause })),
  });
}

const decodeCatalogDocument = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ConnectionCatalogDocument),
);

/** Repeats a whole update, so it reads the catalog again after another device saved first. */
export const retrySharedCatalogConflict = <A, R>(
  update: Effect.Effect<A, ConnectionTransientError, R>,
) => Effect.retry(update, { times: 2, while: (error) => error.httpStatus === CONFLICT });

/**
 * Keeps the catalog on the serving origin (`VITE_SHARED_CATALOG_PATH`, served by
 * `scripts/self-hosted/server.ts`) so every browser behind it shares one set.
 * Writes carry the last ETag read; a 412 means another device saved first.
 */
export function makeSharedCatalogBackend(
  path: string,
  fetchCatalog: typeof fetch = (input, init) => globalThis.fetch(input, init),
): CatalogBackend {
  let etag: string | null = null;

  const request = (operation: "load" | "save", init: RequestInit) =>
    Effect.tryPromise({
      // An expired access-proxy session answers with a redirect to its login
      // page, which must fail instead of being read as the catalog.
      try: () =>
        fetchCatalog(path, {
          ...init,
          cache: "no-store",
          credentials: "same-origin",
          redirect: "error",
        }),
      catch: (cause) => sharedCatalogError(operation, String(cause)),
    });

  return {
    read: Effect.gen(function* () {
      const response = yield* request("load", { method: "GET" });
      if (response.status === 404) {
        etag = null;
        return null;
      }
      if (!response.ok) {
        return yield* sharedCatalogError("load", `HTTP ${response.status}`);
      }
      const raw = yield* Effect.tryPromise({
        try: () => response.text(),
        catch: (cause) => sharedCatalogError("load", String(cause)),
      });
      // The catalog store replaces a document it cannot decode with an empty one, which here would
      // reach every browser, so an unknown document fails the read instead.
      yield* decodeCatalogDocument(raw).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Could not decode the shared connection catalog.", {
            error: error.message,
          }),
        ),
        Effect.mapError(
          () =>
            new ConnectionTransientError({
              reason: "remote-unavailable",
              ...translatableDetail(
                msg(
                  "This page cannot read the shared connection catalog. A newer version of the app may have saved it. Reload the page to update it.",
                ),
              ),
            }),
        ),
      );
      etag = response.headers.get("ETag");
      return raw;
    }),
    write: Effect.fn("web.sharedCatalog.write")(function* (raw) {
      const response = yield* request("save", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...(etag === null ? { "If-None-Match": "*" } : { "If-Match": etag }),
        },
        body: raw,
      });
      if (response.status === CONFLICT) {
        return yield* new ConnectionTransientError({
          reason: "remote-unavailable",
          httpStatus: CONFLICT,
          ...translatableDetail(
            msg(
              "Could not save the shared connection catalog: another device changed it. Try again.",
            ),
          ),
        });
      }
      if (!response.ok) {
        return yield* sharedCatalogError("save", `HTTP ${response.status}`);
      }
      etag = response.headers.get("ETag");
    }),
  };
}

export function sharedCatalogBackendFromEnv(): CatalogBackend | null {
  const path: unknown = import.meta.env.VITE_SHARED_CATALOG_PATH;
  return typeof path === "string" && path.trim() !== ""
    ? makeSharedCatalogBackend(path.trim())
    : null;
}

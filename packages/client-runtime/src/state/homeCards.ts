import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const REFRESH_MS = 60_000;

/** Reads the home cards every minute while mounted, and at once when the source address changes. */
export function createHomeCardsQuery<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, ER>,
  settingsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<Pick<ServerSettings, "homeCards"> | null>,
) {
  const sourceAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(settingsAtom(environmentId))?.homeCards.quotaUrl ?? "").pipe(
      Atom.withLabel(`environment-data:home-cards:source:${environmentId}`),
    ),
  );
  return createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:home-cards:read",
    tag: WS_METHODS.homeCardsRead,
    staleTimeMs: REFRESH_MS,
    refreshIntervalMs: REFRESH_MS,
    // Long enough that a page hidden for a while comes back with its cards filled.
    idleTtlMs: 30 * 60_000,
    refreshTrigger: ({ environmentId }) => sourceAtom(environmentId),
  });
}

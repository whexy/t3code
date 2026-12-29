import { FleetPairing } from "@t3tools/client-runtime/connection";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";

/** Mints a fresh bundle each time a reader mounts it or refreshes it. */
export const fleetPairingAtom = connectionAtomRuntime
  .atom(FleetPairing.mintFleetPairing())
  .pipe(Atom.withLabel("nitro:connection:fleet-pairing"));

export const redeemFleetPairing = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:connection:redeem-fleet-pairing",
  execute: (pairingUrls: ReadonlyArray<string>) => FleetPairing.redeemFleetPairing(pairingUrls),
});

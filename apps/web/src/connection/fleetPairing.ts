import { FleetPairing } from "@t3tools/client-runtime/connection";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "./runtime";

export const mintFleetPairing = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:mint-fleet-pairing",
  execute: (_: void) => FleetPairing.mintFleetPairing(),
});

export const redeemFleetPairing = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:redeem-fleet-pairing",
  concurrency: {
    mode: "singleFlight",
    key: (pairingUrls: ReadonlyArray<string>) => JSON.stringify(pairingUrls),
  },
  execute: (pairingUrls: ReadonlyArray<string>) => FleetPairing.redeemFleetPairing(pairingUrls),
});

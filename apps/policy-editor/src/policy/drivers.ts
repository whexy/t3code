import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";

import {
  knownDriverLabels,
  makeManagedProviders,
} from "../../../server/src/policy/managedProviders.ts";

export interface KnownDriver {
  readonly id: ProviderDriverKind;
  readonly label: string;
  /** Whether a pin may set `binaryPath` and `launchArgs`, which land in the driver's config. */
  readonly binaryPath: boolean;
  readonly launchArgs: boolean;
}

const accepts = (driver: ProviderDriverKind, field: "binaryPath" | "launchArgs") =>
  makeManagedProviders(
    { instances: Object.fromEntries([[driver, { locked: true, [field]: "x" }]]) },
    undefined,
    "linux",
  )._tag === "Valid";

/** The drivers `limits.providers` may name. */
export const KNOWN_DRIVERS: ReadonlyArray<KnownDriver> = knownDriverLabels().map(
  ({ driver, label }) => ({
    id: driver,
    label,
    binaryPath: accepts(driver, "binaryPath"),
    launchArgs: accepts(driver, "launchArgs"),
  }),
);

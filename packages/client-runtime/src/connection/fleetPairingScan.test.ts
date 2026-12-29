import { describe, expect, it } from "@effect/vitest";
import { mSource } from "gt-i18n";

import * as FleetPairing from "./fleetPairing.ts";
import {
  EMPTY_BUNDLE_SCAN,
  type BundleScanPlan,
  type BundleScanState,
  bundleScanReport,
  createFleetPairingScan,
  type FleetScanForm,
  type FleetScanOutcome,
  planBundleScan,
  recordBundleScan,
} from "./fleetPairingScan.ts";

const host = (name: string) => `https://${name}.example.test/pair#token=${name}-token`;
const paired = (label: string): FleetPairing.FleetRedeemResult => ({
  _tag: "Paired",
  label,
});
const already = (label: string): FleetPairing.FleetRedeemResult => ({
  _tag: "AlreadyPaired",
  label,
});
const failed = (label: string): FleetPairing.FleetRedeemResult => ({
  _tag: "Failed",
  label,
  detail: "Unreachable",
});

function partLink(bundle: string, urls: ReadonlyArray<string>, part: number, parts: number) {
  const link = new URL(FleetPairing.buildPairingBundleLink(urls));
  link.searchParams.set("part", String(part));
  link.searchParams.set("parts", String(parts));
  link.searchParams.set("bundle", bundle);
  return link.toString();
}

function redeemPlan(state: BundleScanState, value: string) {
  const plan = planBundleScan(state, value);
  if (plan?.kind !== "redeem") throw new Error(`expected a redeem, got ${plan?.kind}`);
  return plan;
}

function redeem(
  state: BundleScanState,
  value: string,
  results: ReadonlyArray<FleetPairing.FleetRedeemResult>,
): { readonly plan: Extract<BundleScanPlan, { kind: "redeem" }>; readonly state: BundleScanState } {
  const plan = redeemPlan(state, value);
  return { plan, state: recordBundleScan(plan, results) };
}

describe("planBundleScan", () => {
  it("leaves ordinary links and single-host app links to the single-host path", () => {
    const single = FleetPairing.buildPairingBundleLink([host("mudd")]);
    expect(planBundleScan(EMPTY_BUNDLE_SCAN, host("mudd"))).toBeNull();
    expect(planBundleScan(EMPTY_BUNDLE_SCAN, single)).toBeNull();
  });

  it("takes codes in any order and reports what is left", () => {
    const code1 = partLink("b1", [host("mudd")], 1, 3);
    const code2 = partLink("b1", [host("deimos"), host("neith")], 2, 3);
    const code3 = partLink("b1", [host("phobos")], 3, 3);

    let step = redeem(EMPTY_BUNDLE_SCAN, code3, [paired("phobos")]);
    expect(step.plan.allScanned).toBe(false);
    expect(bundleScanReport(step.state).nextPart).toBe(1);
    expect(planBundleScan(step.state, code3)).toEqual({ kind: "done", part: 3, parts: 3 });

    step = redeem(step.state, code1, [already("mudd")]);
    expect(bundleScanReport(step.state).nextPart).toBe(2);
    expect(planBundleScan(step.state, code1)?.kind).toBe("done");

    step = redeem(step.state, code2, [paired("deimos"), paired("neith")]);
    expect(step.plan.allScanned).toBe(true);
    const report = bundleScanReport(step.state);
    expect(report.nextPart).toBeNull();
    expect(report.failedParts).toEqual([]);
    expect(report.results.map((result) => result.label)).toEqual([
      "phobos",
      "mudd",
      "deimos",
      "neith",
    ]);
  });

  it("retries only the hosts of a code that failed", () => {
    const code1 = partLink("b1", [host("mudd"), host("deimos"), host("neith")], 1, 2);
    const code2 = partLink("b1", [host("phobos")], 2, 2);

    let step = redeem(EMPTY_BUNDLE_SCAN, code1, [
      paired("mudd"),
      failed("deimos"),
      already("neith"),
    ]);
    step = redeem(step.state, code2, [paired("phobos")]);
    expect(bundleScanReport(step.state).failedParts).toEqual([1]);

    const retry = redeemPlan(step.state, code1);
    expect(retry.pairingUrls).toEqual([host("deimos")]);
    expect(retry.allScanned).toBe(true);
    const retried = recordBundleScan(retry, [paired("deimos")]);
    expect(bundleScanReport(retried).failedParts).toEqual([]);
    expect(bundleScanReport(retried).results.map((result) => result._tag)).toEqual([
      "Paired",
      "Paired",
      "AlreadyPaired",
      "Paired",
    ]);
  });

  it("starts over for codes from another mint", () => {
    const { state } = redeem(EMPTY_BUNDLE_SCAN, partLink("b1", [host("mudd")], 1, 2), [
      paired("mudd"),
    ]);
    const fresh = redeemPlan(state, partLink("b2", [host("mudd")], 1, 2));
    expect(fresh.base.scanned.size).toBe(0);
    expect(fresh.pairingUrls).toEqual([host("mudd")]);
  });
});

describe("createFleetPairingScan", () => {
  it("pairs each code as it is scanned and finishes the form with the last one", async () => {
    const code1 = partLink("b1", [host("mudd")], 1, 2);
    const code2 = partLink("b1", [host("deimos"), host("neith")], 2, 2);
    const redeems: Array<{
      readonly pairingUrls: ReadonlyArray<string>;
      readonly settle: (results: ReadonlyArray<FleetPairing.FleetRedeemResult>) => void;
    }> = [];
    const statuses: Array<string | null> = [];
    const used: Array<string> = [];
    const announced: Array<string> = [];
    let finished: Promise<FleetScanOutcome> | undefined;
    const partDone = Promise.withResolvers<void>();
    const form: FleetScanForm = {
      resolve: mSource,
      addingRoute: false,
      redeem: (pairingUrls) =>
        new Promise((settle) => {
          redeems.push({ pairingUrls, settle });
        }),
      showStatus: (status) => statuses.push(status?.message ?? null),
      feedback: () => partDone.resolve(),
      onLinkUsed: (link) => used.push(link),
      onPaired: (title, message) => announced.push(`${title}: ${message}`),
      finish: (redeem) => {
        finished = redeem();
      },
    };
    const scan = createFleetPairingScan();

    expect(scan.take(host("mudd"), form)).toBe(false);
    expect(scan.take(code1, form)).toBe(true);
    // The camera still sees the first code, then moves to the second while the first one pairs.
    expect(scan.take(code1, form)).toBe(true);
    expect(scan.take(code2, form)).toBe("busy");
    expect(redeems.map((redeem) => redeem.pairingUrls)).toEqual([[host("mudd")]]);

    redeems[0]!.settle([paired("mudd")]);
    await partDone.promise;
    expect(statuses.at(-1)).toBe("Paired mudd from code 1 of 2. Scan code 2.");
    expect(finished).toBeUndefined();

    expect(scan.take(code2, form)).toBe(true);
    redeems[1]!.settle([paired("deimos"), already("neith")]);
    expect(await finished).toEqual({ ok: true, error: null });
    expect(statuses.at(-1)).toBeNull();
    expect(used).toEqual([code1, code2]);
    expect(announced).toEqual(["Paired 2 environments: mudd, deimos\nAlready paired: neith."]);
  });
});

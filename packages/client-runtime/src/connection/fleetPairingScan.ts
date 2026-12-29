import { msg, type M } from "gt-i18n";

import {
  type FleetRedeemResult,
  readPairingBundle,
  readPairingBundlePart,
  summarizeFleetRedeem,
} from "./fleetPairing.ts";

interface UrlResult {
  readonly part: number;
  readonly result: FleetRedeemResult;
}

/** Progress through one minted set of codes, kept per pairing URL so failed hosts can be retried. */
export interface BundleScanState {
  readonly bundle: string | null;
  readonly parts: number;
  readonly scanned: ReadonlySet<number>;
  readonly results: ReadonlyMap<string, UrlResult>;
}

export const EMPTY_BUNDLE_SCAN: BundleScanState = {
  bundle: null,
  parts: 0,
  scanned: new Set(),
  results: new Map(),
};

export type BundleScanPlan =
  | {
      readonly kind: "redeem";
      /** The state this redeem adds to: the current codes' progress, or a fresh start. */
      readonly base: BundleScanState;
      readonly part: number;
      readonly parts: number;
      /** This code's hosts that have not paired yet. */
      readonly pairingUrls: ReadonlyArray<string>;
      /** After this code, every code has been scanned at least once. */
      readonly allScanned: boolean;
    }
  | { readonly kind: "done"; readonly part: number; readonly parts: number };

const isDone = (entry: UrlResult | undefined) =>
  entry !== undefined && entry.result._tag !== "Failed";

/**
 * What a scanned or pasted value asks for, or null when it is not a fleet code: several hosts, or
 * one code of several. A host that paired, or was already paired, is never redeemed again: its
 * link is spent or unused.
 */
export function planBundleScan(state: BundleScanState, value: string): BundleScanPlan | null {
  const link = value.trim();
  const pairingUrls = readPairingBundle(link);
  if (pairingUrls === null) return null;
  const position = readPairingBundlePart(link);
  if (position === null && pairingUrls.length < 2) return null;
  // A code with no part params is its own set; its tokens make the link unique.
  const { bundle, part, parts } = position ?? { bundle: link, part: 1, parts: 1 };
  const base: BundleScanState =
    state.bundle === bundle ? state : { ...EMPTY_BUNDLE_SCAN, bundle, parts };
  const remaining = pairingUrls.filter((url) => !isDone(base.results.get(url)));
  if (remaining.length === 0) return { kind: "done", part, parts };
  return {
    kind: "redeem",
    base,
    part,
    parts,
    pairingUrls: remaining,
    allScanned: new Set([...base.scanned, part]).size === parts,
  };
}

/** Results arrive in the order of the plan's pairing URLs. */
export function recordBundleScan(
  plan: Extract<BundleScanPlan, { kind: "redeem" }>,
  results: ReadonlyArray<FleetRedeemResult>,
): BundleScanState {
  const merged = new Map(plan.base.results);
  plan.pairingUrls.forEach((url, index) => {
    const result = results[index];
    if (result !== undefined) merged.set(url, { part: plan.part, result });
  });
  return {
    ...plan.base,
    scanned: new Set([...plan.base.scanned, plan.part]),
    results: merged,
  };
}

export function bundleScanReport(state: BundleScanState): {
  readonly results: ReadonlyArray<FleetRedeemResult>;
  /** The lowest code not scanned yet, or null once every code has been scanned. */
  readonly nextPart: number | null;
  /** Codes holding a host that failed, to scan again. */
  readonly failedParts: ReadonlyArray<number>;
} {
  const entries = [...state.results.values()];
  let nextPart: number | null = null;
  for (let part = state.parts; part >= 1; part -= 1) {
    if (!state.scanned.has(part)) nextPart = part;
  }
  return {
    results: entries.map((entry) => entry.result),
    nextPart,
    failedParts: [
      ...new Set(entries.flatMap((entry) => (entry.result._tag === "Failed" ? [entry.part] : []))),
    ].sort((a, b) => a - b),
  };
}

export interface FleetScanStatus {
  readonly message: string;
  /** One line per host that failed. */
  readonly failures: ReadonlyArray<string>;
  readonly note: string | null;
}

/** How a finished set of codes leaves the form; `error` is null when the status already says why. */
export interface FleetScanOutcome {
  readonly ok: boolean;
  readonly error: string | null;
}

/** What the Add environment form showing the scan provides. */
export interface FleetScanForm {
  readonly resolve: M;
  /** The form adds a route to one saved environment, which a fleet code cannot do. */
  readonly addingRoute: boolean;
  /** Each host's result in order, or null when the redeem itself could not run. */
  readonly redeem: (
    pairingUrls: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<FleetRedeemResult> | null>;
  readonly showStatus: (status: FleetScanStatus | null) => void;
  readonly feedback: (kind: "success" | "error") => void;
  /** Every host in the link is paired, so a field that still holds it can be cleared. */
  readonly onLinkUsed: (link: string) => void;
  /** Every scanned code is done: what to say as the form leaves. */
  readonly onPaired: (title: string, message: string) => void;
  /** Runs the redeem of the last code as the form's own submit. */
  readonly finish: (redeem: () => Promise<FleetScanOutcome>) => void;
}

type RedeemPlan = Extract<BundleScanPlan, { kind: "redeem" }>;

const statusOf = (message: string): FleetScanStatus => ({ message, failures: [], note: null });

/**
 * Pairs from fleet codes scanned or pasted on an Add environment form. Each code pairs as it is
 * scanned; once every code has been scanned, a run with no failures left hands its outcome to
 * `finish`, so the form leaves the way it does after a single pairing. With failures left the form
 * stays, and scanning a failed code again retries only its failed hosts.
 */
export function createFleetPairingScan() {
  let state = EMPTY_BUNDLE_SCAN;
  // The camera reports a code several times a second; one redeem runs at a time.
  let redeeming: string | null = null;

  const redeem = async (link: string, plan: RedeemPlan, form: FleetScanForm) => {
    if (plan.parts > 1) {
      form.showStatus(
        statusOf(
          form.resolve(msg`Pairing code ${{ number: plan.part }} of ${{ total: plan.parts }}…`),
        ),
      );
    }
    const results = await form.redeem(plan.pairingUrls);
    redeeming = null;
    if (results === null) return null;
    state = recordBundleScan(plan, results);
    if (results.every((result) => result._tag !== "Failed")) form.onLinkUsed(link);
    return { results, report: bundleScanReport(state) };
  };

  const redeemPart = async (link: string, plan: RedeemPlan, form: FleetScanForm) => {
    const { resolve } = form;
    const redeemed = await redeem(link, plan, form);
    if (redeemed === null) {
      form.showStatus(
        statusOf(
          resolve(
            msg`Couldn't pair code ${{ number: plan.part }} of ${{ total: plan.parts }}. Scan it again.`,
          ),
        ),
      );
      form.feedback("error");
      return;
    }
    const summary = summarizeFleetRedeem(redeemed.results, resolve);
    const soFar = summarizeFleetRedeem(redeemed.report.results, resolve);
    form.showStatus({
      message: resolve(
        msg`${{ outcome: summary.title }} from code ${{ number: plan.part }} of ${{ total: plan.parts }}. Scan code ${{ next: String(redeemed.report.nextPart) }}.`,
      ),
      failures: soFar.failures,
      note: soFar.alreadyNote,
    });
    form.feedback(summary.outcome === "failed" ? "error" : "success");
  };

  const redeemLast = async (
    link: string,
    plan: RedeemPlan,
    form: FleetScanForm,
  ): Promise<FleetScanOutcome> => {
    const { resolve } = form;
    const redeemed = await redeem(link, plan, form);
    if (redeemed === null) {
      form.showStatus(null);
      return { ok: false, error: resolve(msg("Failed to pair with the environments.")) };
    }
    const { results, failedParts } = redeemed.report;
    const summary = summarizeFleetRedeem(results, resolve);
    if (failedParts.length === 0) {
      form.showStatus(null);
      const pairedLine = summary.paired.length > 1 ? [summary.paired.join(", ")] : [];
      form.onPaired(summary.title, [...pairedLine, ...summary.details].join("\n"));
      return { ok: true, error: null };
    }
    const outcome = summary.title;
    const codes = failedParts.join(", ");
    form.showStatus({
      message: resolve(
        plan.parts === 1
          ? msg`${{ outcome }}. Scan or paste the code again to retry.`
          : failedParts.length > 1
            ? msg`${{ outcome }}. Scan codes ${{ codes }} again to retry.`
            : msg`${{ outcome }}. Scan code ${{ codes }} again to retry.`,
      ),
      failures: summary.failures,
      note: summary.alreadyNote,
    });
    return { ok: false, error: null };
  };

  /**
   * False when the value is not a fleet code, so the form pairs it the ordinary way. "busy" when
   * another code is still pairing: this one was not taken, so the camera has to stay on it.
   */
  const take = (value: string, form: FleetScanForm): boolean | "busy" => {
    const plan = planBundleScan(state, value);
    if (plan === null) return false;
    const link = value.trim();
    if (redeeming !== null) return redeeming === link ? true : "busy";
    const { resolve } = form;
    if (form.addingRoute) {
      form.showStatus(
        statusOf(
          resolve(
            msg(
              "This link pairs several environments. To add a route, use one environment's own pairing link.",
            ),
          ),
        ),
      );
      form.feedback("error");
      return true;
    }
    if (plan.kind === "done") {
      form.showStatus(
        statusOf(
          resolve(
            plan.parts > 1
              ? msg`Code ${{ number: plan.part }} of ${{ total: plan.parts }} is already done.`
              : msg("This code is already done."),
          ),
        ),
      );
      form.onLinkUsed(link);
      return true;
    }
    redeeming = link;
    if (plan.allScanned) form.finish(() => redeemLast(link, plan, form));
    else void redeemPart(link, plan, form);
    return true;
  };

  return { take };
}

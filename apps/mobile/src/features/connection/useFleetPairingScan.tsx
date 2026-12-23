import { FleetPairing } from "@t3tools/client-runtime/connection";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { AccessibilityInfo, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import type { MessageResolver } from "../../i18n/messages";
import type { PairingOutcome } from "../../state/use-remote-environment-registry";
import {
  EMPTY_BUNDLE_SCAN,
  type BundleScanPlan,
  bundleScanReport,
  planBundleScan,
  recordBundleScan,
} from "./fleetPairingScan";
import { alertFleetRedeem, runFleetRedeem } from "./fleetPairingRedeem";

interface FleetScanStatus {
  readonly message: string;
  readonly failures: ReadonlyArray<string>;
  readonly note: string | null;
}

function detailLines(
  results: ReadonlyArray<FleetPairing.FleetRedeemResult>,
  resolve: MessageResolver,
) {
  const summary = FleetPairing.summarizeFleetRedeem(results, resolve);
  return {
    failures: summary.failures,
    note: summary.alreadyNote,
  };
}

type RedeemPlan = Extract<BundleScanPlan, { kind: "redeem" }>;

/**
 * Pairs from fleet codes scanned or pasted on the Add environment screen. Each code pairs as it is
 * scanned; once every code has been scanned, a run with no failures left hands its outcome to
 * `finish`, so the screen leaves the way it does after a single pairing. With failures left the
 * screen stays, and scanning a failed code again retries only its failed hosts.
 */
export function useFleetPairingScan(onLinkUsed: () => void, addingRoute: boolean) {
  const gt = useGT();
  const m = useMessages();
  const state = useRef(EMPTY_BUNDLE_SCAN);
  // The camera reports a code several times a second; one redeem runs at a time.
  const busy = useRef(false);
  const [status, setShownStatus] = useState<FleetScanStatus | null>(null);
  // accessibilityLiveRegion is Android-only; iOS VoiceOver hears the progress through this.
  const setStatus = (next: FleetScanStatus | null) => {
    setShownStatus(next);
    if (next !== null) AccessibilityInfo.announceForAccessibility(next.message);
  };

  const redeem = async (plan: RedeemPlan) => {
    if (plan.parts > 1) {
      setStatus({
        message: gt`Pairing code ${{ number: plan.part }} of ${{ total: plan.parts }}…`,
        failures: [],
        note: null,
      });
    }
    const results = await runFleetRedeem(plan.pairingUrls);
    busy.current = false;
    if (results === null) return null;
    state.current = recordBundleScan(plan, results);
    const report = bundleScanReport(state.current);
    if (results.every((result) => result._tag !== "Failed")) onLinkUsed();
    return { results, report };
  };

  const redeemPart = async (plan: RedeemPlan) => {
    const redeemed = await redeem(plan);
    if (redeemed === null) {
      setStatus({
        message: gt`Couldn't pair code ${{ number: plan.part }} of ${{ total: plan.parts }}. Scan it again.`,
        failures: [],
        note: null,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
    const summary = FleetPairing.summarizeFleetRedeem(redeemed.results, m);
    setStatus({
      message: gt`${{ outcome: summary.title }} from code ${{ number: plan.part }} of ${{ total: plan.parts }}. Scan code ${{ next: String(redeemed.report.nextPart) }}.`,
      ...detailLines(redeemed.report.results, m),
    });
    void Haptics.notificationAsync(
      summary.outcome === "failed"
        ? Haptics.NotificationFeedbackType.Error
        : Haptics.NotificationFeedbackType.Success,
    );
  };

  const redeemLast = async (plan: RedeemPlan): Promise<PairingOutcome> => {
    const redeemed = await redeem(plan);
    if (redeemed === null) {
      setStatus(null);
      return { ok: false, error: gt`Failed to pair with the environments.` };
    }
    const { results, failedParts } = redeemed.report;
    if (failedParts.length === 0) {
      setStatus(null);
      alertFleetRedeem(results, m);
      return { ok: true, error: null };
    }
    const outcome = FleetPairing.summarizeFleetRedeem(results, m).title;
    const codes = failedParts.join(", ");
    setStatus({
      message:
        plan.parts === 1
          ? gt`${{ outcome }}. Scan or paste the code again to retry.`
          : failedParts.length > 1
            ? gt`${{ outcome }}. Scan codes ${{ codes }} again to retry.`
            : gt`${{ outcome }}. Scan code ${{ codes }} again to retry.`,
      ...detailLines(results, m),
    });
    return { ok: false, error: null };
  };

  /** False when the value is not a fleet code, so the screen pairs it the ordinary way. */
  const take = (
    value: string,
    finish: (redeem: () => Promise<PairingOutcome>) => unknown,
  ): boolean => {
    const plan = planBundleScan(state.current, value);
    if (plan === null) return false;
    if (busy.current) return true;
    if (addingRoute) {
      setStatus({
        message: gt`This link pairs several environments. To add a route, use one environment's own pairing link.`,
        failures: [],
        note: null,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return true;
    }
    if (plan.kind === "done") {
      setStatus({
        message:
          plan.parts > 1
            ? gt`Code ${{ number: plan.part }} of ${{ total: plan.parts }} is already done.`
            : gt`This code is already done.`,
        failures: [],
        note: null,
      });
      onLinkUsed();
      return true;
    }
    busy.current = true;
    if (plan.allScanned) finish(() => redeemLast(plan));
    else void redeemPart(plan);
    return true;
  };

  return { take, status };
}

export function FleetPairingScanStatus(props: { readonly status: FleetScanStatus | null }) {
  if (props.status === null) return null;
  return (
    <View className="gap-1 px-4" accessibilityLiveRegion="polite">
      <Text className="text-sm leading-normal text-foreground">{props.status.message}</Text>
      {props.status.failures.map((failure) => (
        <Text key={failure} className="text-sm leading-normal text-danger-foreground">
          {failure}
        </Text>
      ))}
      {props.status.note === null ? null : (
        <Text className="text-sm leading-normal text-foreground-muted">{props.status.note}</Text>
      )}
    </View>
  );
}

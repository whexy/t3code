import { FleetPairingScan } from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Haptics from "expo-haptics";
import { useMessages } from "gt-react-native";
import { useState } from "react";
import { AccessibilityInfo, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { redeemFleetPairing } from "../../connection/fleetPairing";
import { appAtomRegistry } from "../../state/atom-registry";

/** Pairs from fleet codes scanned or pasted on the Add environment screen. */
export function useFleetPairingScan(onLinkUsed: (link: string) => void, addingRoute: boolean) {
  const m = useMessages();
  const [scan] = useState(FleetPairingScan.createFleetPairingScan);
  const [status, setStatus] = useState<FleetPairingScan.FleetScanStatus | null>(null);
  const take = (value: string, finish: FleetPairingScan.FleetScanForm["finish"]) =>
    scan.take(value, {
      resolve: m,
      addingRoute,
      redeem: async (pairingUrls) => {
        const result = await runAtomCommand(appAtomRegistry, redeemFleetPairing, pairingUrls);
        return result._tag === "Success" ? result.value : null;
      },
      // accessibilityLiveRegion is Android-only; iOS VoiceOver hears the progress through this.
      showStatus: (next) => {
        setStatus(next);
        if (next !== null) AccessibilityInfo.announceForAccessibility(next.message);
      },
      feedback: (kind) =>
        void Haptics.notificationAsync(
          kind === "error"
            ? Haptics.NotificationFeedbackType.Error
            : Haptics.NotificationFeedbackType.Success,
        ),
      onLinkUsed,
      onPaired: (title, message) => Dialog.alert(title, message === "" ? undefined : message),
      finish,
    });
  return { take, status };
}

export function FleetPairingScanStatus(props: {
  readonly status: FleetPairingScan.FleetScanStatus | null;
}) {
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

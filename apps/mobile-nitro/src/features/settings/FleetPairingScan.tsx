import { FleetPairingScan } from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useLayoutEffect, useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { redeemFleetPairing } from "../../state/fleetPairing.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useTheme } from "../../ui/theme.ts";
import { alert, impactHaptic } from "../../ui/uikit.ts";

/** apps/mobile's useFleetPairingScan: fleet codes scanned or pasted on the Add environment page. */
export function useFleetPairingScan(onLinkUsed: (link: string) => void) {
  const m = useMessages();
  const [scan] = useState(FleetPairingScan.createFleetPairingScan);
  const [status, setStatus] = useState<FleetPairingScan.FleetScanStatus | null>(null);
  // A redeem outlives the render that started it, and the fields may have changed since.
  const latestOnLinkUsed = useRef(onLinkUsed);
  useLayoutEffect(() => {
    latestOnLinkUsed.current = onLinkUsed;
  });
  const take = (value: string, finish: FleetPairingScan.FleetScanForm["finish"]) =>
    scan.take(value, {
      resolve: m,
      addingRoute: false,
      redeem: async (pairingUrls) => {
        const result = await runAtomCommand(appAtomRegistry, redeemFleetPairing, pairingUrls);
        return result._tag === "Success" ? result.value : null;
      },
      showStatus: setStatus,
      feedback: impactHaptic,
      onLinkUsed: (link) => latestOnLinkUsed.current(link),
      onPaired: alert,
      finish,
    });
  return { take, status };
}

export function FleetPairingScanStatus(props: {
  readonly status: FleetPairingScan.FleetScanStatus;
}) {
  const theme = useTheme();
  const { message, failures, note } = props.status;
  const lines = [
    { text: message, color: theme.foreground },
    ...failures.map((text) => ({ text, color: theme.danger })),
    ...(note === null ? [] : [{ text: note, color: theme.secondary }]),
  ];
  return (
    <View layout={{ gap: 4, paddingLeft: 16, paddingRight: 16 }}>
      {lines.map(({ text, color }) => (
        <Text key={text} fontSize={14} lineHeight={20} color={color} numberOfLines={0}>
          {text}
        </Text>
      ))}
    </View>
  );
}

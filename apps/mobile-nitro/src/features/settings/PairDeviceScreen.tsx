import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { FleetPairing } from "@t3tools/client-runtime/connection";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { copyText } from "../../platform/native.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentCatalog } from "../../state/environments.ts";
import { fleetPairingAtom } from "../../state/fleetPairing.ts";
import { useDeadlinePassed } from "../../state/threadList.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { shareUrl } from "../../ui/uikit.ts";
import { ActionRow, SettingsPage } from "./controls.tsx";
import { PairingQrCode } from "./PairingLinkDetails.tsx";

const FLEET_QR_SIZE = 280;

/** Opens the pairing code page; shown only when this device holds a pairing it can share. */
export function PairDeviceRow() {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const shareable = [...catalog.entries.values()].some(
    (entry) => entry.target._tag === "BearerConnectionTarget",
  );
  if (!shareable) return null;
  return (
    <View layout={{ paddingTop: 20 }}>
      <GroupedSection
        footer={m(msg("Show a code that pairs another device with all your environments."))}
      >
        <GroupedRow
          icon="qrcode.viewfinder"
          title={m(msg("Pair another device"))}
          chevron
          onPress={() => navigation.push("PairDevice", undefined)}
        />
      </GroupedSection>
    </View>
  );
}

/** apps/mobile's PairAnotherDeviceRouteScreen: codes that pair another device with every environment. */
export function PairDeviceScreen() {
  const m = useMessages();
  const result = useAtomValue(fleetPairingAtom);
  const mintAgain = useAtomRefresh(fleetPairingAtom);
  const pairing = AsyncResult.isSuccess(result) ? result.value : null;
  const expired = useDeadlinePassed(pairing?.expiresAtEpochMs ?? null);
  const link = expired ? null : (pairing?.link ?? null);
  return (
    <SettingsPage>
      {pairing === null ? (
        AsyncResult.isFailure(result) ? (
          <CenteredNote
            key="failed"
            tone="danger"
            text={m(msg("Couldn't create a pairing code."))}
          />
        ) : (
          <View key="creating" layout={{ alignItems: "center", gap: 12, paddingTop: 32 }}>
            <ActivityIndicator />
            <CenteredNote text={m(msg("Creating a pairing code…"))} />
          </View>
        )
      ) : (
        // New codes start from the first one.
        <PairingCode key={pairing.link ?? "none"} pairing={pairing} expired={expired} />
      )}
      <GroupedSection key="actions" separated>
        {link === null ? null : (
          <ActionRow
            icon="square.and.arrow.up"
            title={m(msg({ context: "verb, opens the system share sheet" })`Share link`)}
            onPress={() => shareUrl(link)}
          />
        )}
        {link === null ? null : (
          <ActionRow icon="doc.on.doc" title={m(msg("Copy link"))} onPress={() => copyText(link)} />
        )}
        <ActionRow
          icon="arrow.clockwise"
          title={m(msg({ context: "make a new pairing code" })`New code`)}
          busy={result.waiting}
          onPress={mintAgain}
        />
      </GroupedSection>
      {pairing === null ? null : <HostSections key="hosts" hosts={pairing.hosts} />}
    </SettingsPage>
  );
}

function PairingCode(props: {
  readonly pairing: FleetPairing.FleetPairing;
  readonly expired: boolean;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { codes, expiresAtEpochMs } = props.pairing;
  const [index, setIndex] = useState(0);
  const code = codes[index];
  if (code === undefined || expiresAtEpochMs === null || props.expired) {
    return (
      <View layout={{ padding: 24 }} style={{ background: theme.groupedCard, cornerRadius: 24 }}>
        <CenteredNote
          text={
            props.expired
              ? m(msg("This code expired. Make a new one."))
              : m(msg("No environment could create a pairing code."))
          }
        />
      </View>
    );
  }
  const expiresAt = new Date(expiresAtEpochMs).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <View layout={{ alignItems: "center", gap: 12 }}>
      <PairingQrCode url={code} level="L" size={FLEET_QR_SIZE} />
      {codes.length > 1 ? (
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
          <StepButton
            icon="chevron.left"
            title={m(msg("Previous code"))}
            disabled={index === 0}
            onPress={() => setIndex(index - 1)}
          />
          <Text fontSize={17} color={theme.foreground}>
            {m(msg`Code ${{ number: index + 1 }} of ${{ total: codes.length }}`)}
          </Text>
          <StepButton
            icon="chevron.right"
            title={m(msg("Next code"))}
            disabled={index === codes.length - 1}
            onPress={() => setIndex(index + 1)}
          />
        </View>
      ) : null}
      <CenteredNote
        tone="foreground"
        text={
          codes.length > 1
            ? m(
                msg(
                  "On the other device, open Add environment and scan each code in turn, or paste the link there.",
                ),
              )
            : m(
                msg(
                  "On the other device, scan this from Add environment, or paste the link there.",
                ),
              )
        }
      />
      <CenteredNote
        text={m(
          msg`Single use. Expires at ${{ time: expiresAt }}. It grants access to every environment included below.`,
        )}
      />
    </View>
  );
}

function StepButton(props: {
  readonly icon: string;
  readonly title: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityTitle={props.title}
      disabled={props.disabled}
      onPress={props.onPress}
      layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
    >
      <Icon name={props.icon} size={20} color={props.disabled ? theme.tertiary : theme.icon} />
    </Pressable>
  );
}

function CenteredNote(props: { readonly text: string; readonly tone?: "foreground" | "danger" }) {
  const theme = useTheme();
  return (
    <Text
      fontSize={14}
      lineHeight={20}
      color={
        props.tone === "danger"
          ? theme.danger
          : props.tone === "foreground"
            ? theme.foreground
            : theme.secondary
      }
      numberOfLines={0}
      textAlign="center"
      layout={{ paddingLeft: 8, paddingRight: 8 }}
    >
      {props.text}
    </Text>
  );
}

function HostSections(props: { readonly hosts: ReadonlyArray<FleetPairing.FleetHostPairing> }) {
  const m = useMessages();
  const included = props.hosts.filter((host) => host._tag === "Minted");
  const leftOut = props.hosts.flatMap((host) => (host._tag === "Unavailable" ? [host] : []));
  return (
    <>
      {included.length > 0 ? (
        <GroupedSection key="included" title={m(msg("Included"))} separated>
          {included.map((host) => (
            <GroupedRow key={host.environmentId} title={host.label} />
          ))}
        </GroupedSection>
      ) : null}
      {leftOut.length > 0 ? (
        <GroupedSection key="left-out" title={m(msg("Left out"))} separated>
          {leftOut.map((host) => (
            <GroupedRow
              key={host.environmentId}
              title={host.label}
              subtitle={FleetPairing.fleetDetailText(host, m)}
              subtitleLines={0}
            />
          ))}
        </GroupedSection>
      ) : null}
    </>
  );
}

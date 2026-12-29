import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import * as Updates from "expo-updates";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import {
  downloadDevBundle,
  isDevChannelSelected,
  isDevUpdatesSupported,
  reloadIntoSelectedBundle,
  selectDevChannel,
} from "./dev-updates";
import { deriveDevUpdatesState, needsReload, shortCommit } from "./dev-updates.logic";

export function DevUpdatesSection() {
  if (!isDevUpdatesSupported()) return null;
  return <DevUpdatesRows />;
}

function DevUpdatesRows() {
  const gt = useGT();
  const m = useMessages();
  const errorMessage = (error: unknown) => thrownErrorMessage(error, m) ?? String(error);
  const { currentlyRunning, downloadedUpdate } = Updates.useUpdates();
  const [enabled, setEnabled] = useState(isDevChannelSelected);
  const [phase, setPhase] = useState<"idle" | "checking" | "restarting">("idle");
  const state = deriveDevUpdatesState({
    enabled,
    runtimeVersion: currentlyRunning.runtimeVersion ?? null,
    running: currentlyRunning,
    downloaded: downloadedUpdate ?? null,
  });

  async function handleEnabledChange(next: boolean) {
    if (phase !== "idle") return;
    try {
      selectDevChannel(next);
    } catch (error) {
      Dialog.alert(gt`Couldn't switch updates`, errorMessage(error));
      return;
    }
    setEnabled(next);
    if (!next) return;

    setPhase("checking");
    let failure: string | null = null;
    let available = false;
    try {
      available = await downloadDevBundle();
    } catch (error) {
      failure = errorMessage(error);
    }
    setPhase("idle");
    if (available) return;
    if (state.running) {
      if (failure !== null) Dialog.alert(gt`Couldn't get dev updates`, failure);
      return;
    }
    // With no dev bundle on the device, every launch would wait on the server before falling back
    // to the build's bundle, so the switch only stays on once one is downloaded.
    selectDevChannel(false);
    setEnabled(false);
    Dialog.alert(
      failure ? gt`Couldn't get dev updates` : gt`No dev update yet`,
      failure ??
        gt`Nothing from dev has been published for ${{ release: state.runtimeVersion }} yet.`,
    );
  }

  async function handleReload() {
    if (phase !== "idle") return;
    setPhase("restarting");
    try {
      await reloadIntoSelectedBundle();
    } catch (error) {
      setPhase("idle");
      Dialog.alert(gt`Couldn't restart`, errorMessage(error));
    }
  }

  const runningLabel = state.running
    ? gt`Dev · ${{ build: shortCommit(state.running) }}`
    : gt({ context: "app bundle that shipped with the build" })`Built-in`;
  const reloadLabel = state.pending
    ? gt`Reload into dev · ${{ build: shortCommit(state.pending) }}`
    : gt`Reload into built-in`;

  return (
    <SettingsSection
      title={gt`Dev updates`}
      footer={gt`Client builds from the dev branch for this release. They run from the next launch; turning this off returns to the bundle this build shipped with.`}
    >
      <SettingsSwitchRow
        icon="wrench.and.screwdriver"
        label={gt`Dev updates`}
        subtitle={phase === "checking" ? gt`Checking…` : undefined}
        disabled={phase !== "idle"}
        value={state.enabled}
        onValueChange={(next) => void handleEnabledChange(next)}
      />
      <ListRowLayout
        icon="info.circle"
        label={gt({ context: "noun, app version" })`Release`}
        detail={state.runtimeVersion}
      />
      <ListRowLayout
        icon="git.commit"
        label={gt({ context: "label for the app bundle in use" })`Running`}
        detail={runningLabel}
      />
      {needsReload(state) ? (
        <SettingsRow
          icon="arrow.clockwise"
          label={phase === "restarting" ? gt`Restarting…` : reloadLabel}
          disabled={phase !== "idle"}
          onPress={() => void handleReload()}
        />
      ) : null}
    </SettingsSection>
  );
}

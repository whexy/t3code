import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  type SecretRequestSource,
  secretSettingDraft,
  secretSettingDraftValue,
} from "@t3tools/client-runtime/secret-request";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  unlockedWhisperEndpointPatch,
  whisperEndpointForm,
  whisperEndpointLocks,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import {
  CloudSpeechApiKey,
  type CloudSpeechProvider,
  DEFAULT_CLOUD_SPEECH_WHISPER_MODEL,
} from "@t3tools/contracts/speech";
import { cloudSpeechDisclosure } from "@t3tools/shared/speechCopy";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { useState } from "react";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { pendingCloudVoiceChoice } from "../../state/voice.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { alert, confirmAlert, dismissKeyboard } from "../../ui/uikit.ts";
import { ActionRow, FieldRow, Note, SettingsPage } from "./controls.tsx";
import { secretValueSections } from "./ProviderSecretScreens.tsx";

const isApiKey = Schema.is(CloudSpeechApiKey);

/** What a cloud provider receives. This app always uploads a finished recording. */
export const dictationDisclosure = (
  provider: CloudSpeechProvider,
  environment: string,
  resolve: MessageResolver,
) =>
  provider === "whisper"
    ? resolve(
        msg`After you stop, ${{ environment }} sends your recording and vocabulary hints, including project names, to its Whisper-compatible endpoint.`,
      )
    : cloudSpeechDisclosure(provider, environment, resolve);

export const whisperRowDescription = (
  state: { readonly active: boolean; readonly ready: boolean; readonly canManage: boolean },
  resolve: MessageResolver,
) =>
  resolve(
    state.ready
      ? state.active && state.canManage
        ? msg("Tap to manage endpoint")
        : msg("Endpoint set up")
      : state.canManage
        ? msg("Set up an endpoint to use this provider")
        : msg("Ask an environment administrator to set up an endpoint"),
  );

/** apps/mobile's WhisperVoiceEditor: dictation through an endpoint saved on the environment. */
export function WhisperVoiceEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly serverConfig: EnvironmentServerConfig | null;
  readonly sources: ReadonlyArray<SecretRequestSource>;
  /** Whether the environment already has an endpoint URL. */
  readonly ready: boolean;
  /** Whether the environment has a key saved for the endpoint. */
  readonly hasKey: boolean;
  /** Whether saving should also make this device dictate through the endpoint. */
  readonly enable: boolean;
  readonly commitGrant: (commit: () => Promise<void>) => Promise<void>;
  readonly onSaved: () => void;
  readonly onBack: () => void;
}) {
  const m = useMessages();
  const { environmentId, label, serverConfig, sources, hasKey, enable } = props;
  const endpoint = serverConfig?.settings.cloudSpeechWhisper ?? {
    url: "",
    model: DEFAULT_CLOUD_SPEECH_WHISPER_MODEL,
    streamingUrl: "",
  };
  const stored = serverConfig?.settings.cloudSpeechCredentials?.whisper;
  const storedReference =
    isSecretReference(stored) && sources.some((source) => source.id === stored.provider)
      ? stored
      : undefined;
  const locks = whisperEndpointLocks(serverConfig?.managedPolicy, m);
  const managed = locks.url ?? locks.model ?? locks.streamingUrl;
  // Under a policy that pins the URL only the key is the user's to remove.
  const removesEndpoint = locks.url === undefined;
  const [typed, setTyped] = useState(endpoint);
  const [draft, setDraft] = useState(() => secretSettingDraft(storedReference));
  const [saving, setSaving] = useState(false);

  const form = whisperEndpointForm(endpoint, typed, locks);
  const entered = secretSettingDraftValue(draft, sources);
  const credential =
    typeof entered !== "string" ? entered : isApiKey(entered.trim()) ? entered.trim() : undefined;
  const keyInvalid = draft.text.trim() !== "" && credential === undefined;
  const keyChanged =
    credential !== undefined &&
    !(
      isSecretReference(credential) &&
      storedReference?.provider === credential.provider &&
      storedReference.reference === credential.reference
    );
  const canSave = form.valid && !keyInvalid && (enable || form.changed || keyChanged);

  const write = async (patch: ServerSettingsPatch, thenEnable: boolean) => {
    if (saving) return;
    dismissKeyboard();
    const commit = thenEnable ? pendingCloudVoiceChoice(environmentId, "whisper") : null;
    setSaving(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch } },
      { label: "save Whisper endpoint", reportFailure: false },
    );
    setSaving(false);
    if (result._tag !== "Success") {
      alert(
        m(msg("Could not save the endpoint")),
        m(msg("Check the environment connection and your settings permissions.")),
      );
      return;
    }
    if (commit) await props.commitGrant(commit);
    props.onSaved();
  };

  const remove = async () => {
    const confirmed = await confirmAlert(
      removesEndpoint
        ? {
            title: m(msg`Remove the Whisper-compatible endpoint from ${{ environment: label }}?`),
            message: m(msg("Everyone using it for dictation will lose access.")),
            confirmTitle: m(msg("Remove endpoint")),
            destructive: true,
          }
        : {
            title: m(msg`Remove the Whisper endpoint’s API key from ${{ environment: label }}?`),
            message: m(msg("Dictation will reach the endpoint without a key.")),
            confirmTitle: m(msg("Remove API key")),
            destructive: true,
          },
    );
    if (!confirmed) return;
    await write(
      {
        ...(removesEndpoint
          ? {
              cloudSpeechWhisper: unlockedWhisperEndpointPatch(locks, {
                url: "",
                streamingUrl: "",
              }),
            }
          : {}),
        cloudSpeechCredentials: { whisper: "" },
      },
      false,
    );
  };

  return (
    <SettingsPage lazy>
      <Note>{dictationDisclosure("whisper", label, m)}</Note>
      <GroupedSection
        key="endpoint"
        title={m(msg("Endpoint"))}
        separated
        problem={
          form.urlInvalid
            ? m(msg("Enter a full http(s) URL without credentials."))
            : form.streamingUrlInvalid
              ? m(msg("Enter a full wss:// streaming URL without credentials, or leave it empty."))
              : undefined
        }
        footer={
          managed
            ? `${managed} ${m(msg("Dimmed fields can’t be changed here."))}`
            : m(
                msg(
                  "Recordings are posted to this exact URL with the model below. An optional wss:// streaming URL lets web and desktop send audio while you speak.",
                ),
              )
        }
      >
        <FieldRow
          label={m(msg("Endpoint URL"))}
          placeholder="https://example.com/v1/audio/transcriptions"
          defaultValue={endpoint.url}
          verbatim
          disabled={saving || locks.url !== undefined}
          onChange={(url) => setTyped((current) => ({ ...current, url }))}
        />
        <FieldRow
          label={m(msg("Model"))}
          placeholder={DEFAULT_CLOUD_SPEECH_WHISPER_MODEL}
          defaultValue={endpoint.model}
          verbatim
          disabled={saving || locks.model !== undefined}
          onChange={(model) => setTyped((current) => ({ ...current, model }))}
        />
        <FieldRow
          label={m(msg("Streaming URL (optional)"))}
          placeholder="wss://example.com/v1/realtime"
          defaultValue={endpoint.streamingUrl}
          verbatim
          disabled={saving || locks.streamingUrl !== undefined}
          onChange={(streamingUrl) => setTyped((current) => ({ ...current, streamingUrl }))}
        />
      </GroupedSection>
      {secretValueSections(m, {
        setting: {
          label: m(msg("API key")),
          description: m(
            msg`Only for an endpoint that asks for one. It is sent as a Bearer token, and anyone with dictation access to ${{ environment: label }} can use it.`,
          ),
          placeholder: m(msg("API key")),
          secret: true,
          stored: hasKey && storedReference === undefined,
        },
        title: m(msg("API key (optional)")),
        draft,
        sources,
        problem: keyInvalid
          ? (sources.find((source) => source.id === draft.sourceId)?.invalidReferenceMessage ??
            m(msg("Enter a valid API key.")))
          : undefined,
        saving,
        onChange: setDraft,
      })}
      <GroupedSection key="actions">
        <ActionRow
          icon="checkmark.circle"
          title={enable ? m(msg("Save and enable")) : m(msg("Save"))}
          busy={saving}
          disabled={!canSave}
          onPress={() =>
            void write(
              {
                cloudSpeechWhisper: form.patch,
                ...(keyChanged ? { cloudSpeechCredentials: { whisper: credential } } : {}),
              },
              enable,
            )
          }
        />
        {(removesEndpoint ? props.ready : hasKey) ? (
          <ActionRow
            icon="trash"
            title={
              removesEndpoint
                ? m(msg("Remove endpoint from environment"))
                : m(msg("Remove API key"))
            }
            destructive
            disabled={saving}
            onPress={() => void remove()}
          />
        ) : null}
      </GroupedSection>
      <GroupedSection key="back">
        <ActionRow
          icon="chevron.left"
          title={m(msg("Back to providers"))}
          disabled={saving}
          onPress={props.onBack}
        />
      </GroupedSection>
    </SettingsPage>
  );
}

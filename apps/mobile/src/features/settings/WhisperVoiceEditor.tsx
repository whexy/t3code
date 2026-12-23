import {
  configuredSecretSources,
  secretRequestReference,
} from "@t3tools/client-runtime/secret-request";
import {
  unlockedWhisperEndpointPatch,
  whisperEndpointLocks,
} from "@t3tools/client-runtime/voice-input";
import type { SecretProviderId } from "@t3tools/contracts/secretReference";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import {
  CloudSpeechApiKey,
  CloudSpeechWhisperModel,
  CloudSpeechWhisperStreamingUrl,
  CloudSpeechWhisperUrl,
  DEFAULT_CLOUD_SPEECH_WHISPER_MODEL,
} from "@t3tools/contracts/speech";
import { cloudSpeechDisclosure } from "@t3tools/shared/speechCopy";
import { msg, useGT, useMessages } from "gt-react-native";
import * as Schema from "effect/Schema";
import Constants from "expo-constants";
import { useState } from "react";
import { TextInput, View } from "react-native";
import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import type { MessageResolver } from "../../i18n/messages";
import type { EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { pendingCloudVoiceChoice } from "../voice-input/voiceDestination";

const isApiKey = Schema.is(CloudSpeechApiKey);
const isUrl = Schema.is(CloudSpeechWhisperUrl);
const isModel = Schema.is(CloudSpeechWhisperModel);
const isStreamingUrl = Schema.is(CloudSpeechWhisperStreamingUrl);
const FIELD = "rounded-lg bg-background px-3 py-2 text-foreground";

function enableChoice(commit: () => void, resolve: MessageResolver) {
  try {
    commit();
  } catch {
    Dialog.alert(
      resolve(msg("Could not enable cloud dictation")),
      resolve(msg("Check device storage and choose the provider again.")),
    );
  }
}

/** Sets up dictation through an OpenAI Whisper-compatible endpoint saved on the environment. */
export function WhisperVoiceEditor({
  environment,
  ready,
  hasKey,
  enable,
  canManage,
  onSaved,
  onBack,
}: {
  environment: EnvironmentPresentation;
  /** Whether the environment already has an endpoint URL. */
  ready: boolean;
  /** Whether the environment has a key saved for the endpoint. */
  hasKey: boolean;
  /** Whether saving should also make this device dictate through the endpoint. */
  enable: boolean;
  canManage: boolean;
  onSaved: () => void;
  onBack: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const id = environment.environmentId;
  const settings = environment.serverConfig?.settings;
  const endpoint = settings?.cloudSpeechWhisper ?? {
    url: "",
    model: DEFAULT_CLOUD_SPEECH_WHISPER_MODEL,
    streamingUrl: "",
  };
  const stored = settings?.cloudSpeechCredentials?.whisper;
  const locks = whisperEndpointLocks(environment.serverConfig?.managedPolicy, messages);
  // Under a policy that pins the URL only the key is the user's to remove.
  const removesEndpoint = locks.url === undefined;
  const managed = locks.url ?? locks.model ?? locks.streamingUrl;
  const sources =
    Constants.expoConfig?.extra?.secretsFeatureEnabled === true &&
    environment.serverConfig?.secretReferences &&
    settings
      ? configuredSecretSources(settings.secretProviders)
      : [];
  const storedReference =
    isSecretReference(stored) && sources.some((candidate) => candidate.id === stored.provider)
      ? stored
      : null;
  const [url, setUrl] = useState(endpoint.url);
  const [model, setModel] = useState(endpoint.model);
  const [streamingUrl, setStreamingUrl] = useState(endpoint.streamingUrl);
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(
    storedReference?.provider ?? null,
  );
  const [draft, setDraft] = useState(storedReference?.reference ?? "");
  const [saving, setSaving] = useState(false);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save Whisper endpoint",
    reportFailure: false,
  });

  const source = sources.find((candidate) => candidate.id === sourceId);
  const credential =
    sourceId !== null
      ? source && secretRequestReference(source, draft)
      : isApiKey(draft.trim())
        ? draft.trim()
        : undefined;
  const keyChanged =
    credential !== undefined &&
    !(
      isSecretReference(credential) &&
      storedReference?.provider === credential.provider &&
      storedReference.reference === credential.reference
    );
  const nextUrl = url.trim();
  const nextModel = model.trim();
  const urlInvalid = nextUrl !== "" && !isUrl(nextUrl);
  const nextStreamingUrl = streamingUrl.trim();
  const streamingUrlInvalid = !isStreamingUrl(nextStreamingUrl);
  const keyReady = !draft.trim() || credential !== undefined;
  const changed =
    nextUrl !== endpoint.url ||
    nextModel !== endpoint.model ||
    nextStreamingUrl !== endpoint.streamingUrl ||
    keyChanged;
  const canSave =
    nextUrl !== "" &&
    !urlInvalid &&
    !streamingUrlInvalid &&
    isModel(nextModel) &&
    keyReady &&
    (enable || changed);

  const write = async (patch: ServerSettingsPatch, thenEnable: boolean) => {
    if (saving) return;
    const commit = thenEnable ? pendingCloudVoiceChoice(id, "whisper") : null;
    setSaving(true);
    const result = await updateSettings({ environmentId: id, input: { patch } });
    setSaving(false);
    if (result._tag !== "Success")
      return Dialog.alert(
        gt`Could not save the endpoint`,
        gt`Check the environment connection and your settings permissions.`,
      );
    if (commit) enableChoice(commit, messages);
    onSaved();
  };
  const save = () => {
    if (!canSave) return;
    void write(
      {
        cloudSpeechWhisper: unlockedWhisperEndpointPatch(locks, {
          url: nextUrl,
          model: nextModel,
          streamingUrl: nextStreamingUrl,
        }),
        ...(keyChanged ? { cloudSpeechCredentials: { whisper: credential } } : {}),
      },
      enable,
    );
  };

  return (
    <>
      <Text className="px-2 text-sm text-foreground-muted">
        {cloudSpeechDisclosure("whisper", environment.label, messages)}
      </Text>
      {canManage ? (
        <>
          <ListSection
            title={gt`Endpoint`}
            footer={
              urlInvalid
                ? gt`Enter a full http(s) URL without credentials.`
                : streamingUrlInvalid
                  ? gt`Enter a full wss:// streaming URL without credentials, or leave it empty.`
                  : managed
                    ? `${managed} ${gt`Dimmed fields can’t be changed here.`}`
                    : gt`Recordings are posted to this exact URL with the model below. An optional wss:// streaming URL lets web and desktop send audio while you speak.`
            }
          >
            <View className="gap-3 px-4 py-3">
              <TextInput
                accessibilityLabel={gt`Whisper endpoint URL`}
                placeholder="https://example.com/v1/audio/transcriptions"
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                editable={!saving && locks.url === undefined}
                returnKeyType="done"
                onSubmitEditing={save}
                value={url}
                onChangeText={setUrl}
                className={locks.url ? `${FIELD} opacity-50` : FIELD}
              />
              <TextInput
                accessibilityLabel={gt`Whisper model`}
                placeholder={DEFAULT_CLOUD_SPEECH_WHISPER_MODEL}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                editable={!saving && locks.model === undefined}
                returnKeyType="done"
                onSubmitEditing={save}
                value={model}
                onChangeText={setModel}
                className={locks.model ? `${FIELD} opacity-50` : FIELD}
              />
              <TextInput
                accessibilityLabel={gt`Whisper streaming URL`}
                placeholder={gt`Streaming URL (optional, wss://)`}
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                editable={!saving && locks.streamingUrl === undefined}
                returnKeyType="done"
                onSubmitEditing={save}
                value={streamingUrl}
                onChangeText={setStreamingUrl}
                className={locks.streamingUrl ? `${FIELD} opacity-50` : FIELD}
              />
            </View>
          </ListSection>
          <ListSection
            title={gt`API key (optional)`}
            footer={
              draft && !credential
                ? (source?.invalidReferenceMessage ?? gt`Enter a valid API key.`)
                : gt`Only for an endpoint that asks for one. It is sent as a Bearer token, and anyone with dictation access to ${{ environment: environment.label }} can use it.`
            }
          >
            <View className="gap-3 px-4 py-3">
              {sources.length > 0 && (
                <View className="flex-row flex-wrap gap-2">
                  <Chip
                    label={gt({ context: "enter the secret value directly" })`Value`}
                    size="small"
                    selected={sourceId === null}
                    disabled={saving}
                    onPress={() => {
                      setDraft("");
                      setSourceId(null);
                    }}
                  />
                  {sources.map((candidate) => (
                    <Chip
                      key={candidate.id}
                      label={candidate.label}
                      size="small"
                      selected={sourceId === candidate.id}
                      disabled={saving}
                      onPress={() => {
                        setDraft("");
                        setSourceId(candidate.id);
                      }}
                    />
                  ))}
                </View>
              )}
              <TextInput
                key={sourceId ?? "literal"}
                accessibilityLabel={
                  sourceId ? gt`Whisper endpoint API key reference` : gt`Whisper endpoint API key`
                }
                placeholder={
                  source?.referencePlaceholder ??
                  (hasKey ? gt`Saved key · enter a new one to replace` : gt`API key`)
                }
                secureTextEntry={sourceId === null}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                importantForAutofill="no"
                maxLength={4096}
                editable={!saving}
                returnKeyType="done"
                onSubmitEditing={save}
                value={draft}
                onChangeText={setDraft}
                className={FIELD}
              />
            </View>
          </ListSection>
          <ListSection>
            <ListActionRow
              label={enable ? gt`Save and enable` : gt`Save`}
              loading={saving}
              disabled={!canSave}
              onPress={save}
            />
            {(removesEndpoint ? ready : hasKey) ? (
              <View className="border-t border-border-subtle">
                <ListActionRow
                  tone="danger"
                  label={
                    removesEndpoint ? gt`Remove endpoint from environment` : gt`Remove API key`
                  }
                  disabled={saving}
                  onPress={() =>
                    Dialog.confirm(
                      removesEndpoint
                        ? {
                            title: gt`Remove the Whisper-compatible endpoint from ${{ environment: environment.label }}?`,
                            message: gt`Everyone using it for dictation will lose access.`,
                            confirmText: gt`Remove endpoint`,
                            destructive: true,
                            onConfirm: () =>
                              void write(
                                {
                                  cloudSpeechWhisper: unlockedWhisperEndpointPatch(locks, {
                                    url: "",
                                    streamingUrl: "",
                                  }),
                                  cloudSpeechCredentials: { whisper: "" },
                                },
                                false,
                              ),
                          }
                        : {
                            title: gt`Remove the Whisper endpoint’s API key from ${{ environment: environment.label }}?`,
                            message: gt`Dictation will reach the endpoint without a key.`,
                            confirmText: gt`Remove API key`,
                            destructive: true,
                            onConfirm: () =>
                              void write({ cloudSpeechCredentials: { whisper: "" } }, false),
                          },
                    )
                  }
                />
              </View>
            ) : null}
          </ListSection>
        </>
      ) : (
        <ListSection>
          <ListActionRow
            label={gt`Ask an administrator to set up the endpoint`}
            disabled
            onPress={() => {}}
          />
        </ListSection>
      )}
      <ListSection>
        <ListActionRow label={gt`Back to providers`} disabled={saving} onPress={onBack} />
      </ListSection>
    </>
  );
}

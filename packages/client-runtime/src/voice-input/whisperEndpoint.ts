import { isManagedSettingPath, type ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { CloudSpeechWhisperEndpoint, ServerSettingsPatch } from "@t3tools/contracts/settings";
import {
  CloudSpeechWhisperModel,
  CloudSpeechWhisperStreamingUrl,
  CloudSpeechWhisperUrl,
} from "@t3tools/contracts/speech";
import * as Schema from "effect/Schema";
import { mSource, msg, type M } from "gt-i18n";

const isUrl = Schema.is(CloudSpeechWhisperUrl);
const isStreamingUrl = Schema.is(CloudSpeechWhisperStreamingUrl);
const isModel = Schema.is(CloudSpeechWhisperModel);

type WhisperEndpointPatch = NonNullable<ServerSettingsPatch["cloudSpeechWhisper"]>;
export type WhisperEndpointLocks = Readonly<Record<keyof WhisperEndpointPatch, string | undefined>>;

/** "Managed by <organization>." for each Whisper endpoint field the environment's policy locks. */
export function whisperEndpointLocks(
  policy: ManagedPolicySummary | undefined,
  resolve: M = mSource,
): WhisperEndpointLocks {
  const reason = (field: keyof WhisperEndpointPatch) =>
    policy !== undefined && isManagedSettingPath(policy, `cloudSpeechWhisper.${field}`)
      ? resolve(msg`Managed by ${{ organization: policy.organization }}.`)
      : undefined;
  return { url: reason("url"), model: reason("model"), streamingUrl: reason("streamingUrl") };
}

/** The server refuses a write that changes a locked field, so saves leave those out. */
export function unlockedWhisperEndpointPatch(
  locks: WhisperEndpointLocks,
  { url, model, streamingUrl }: WhisperEndpointPatch,
): WhisperEndpointPatch {
  return {
    ...(locks.url === undefined && url !== undefined ? { url } : {}),
    ...(locks.model === undefined && model !== undefined ? { model } : {}),
    ...(locks.streamingUrl === undefined && streamingUrl !== undefined ? { streamingUrl } : {}),
  };
}

/** What the typed endpoint fields amount to: which are wrong, and what saving them writes. */
export function whisperEndpointForm(
  saved: CloudSpeechWhisperEndpoint,
  typed: CloudSpeechWhisperEndpoint,
  locks: WhisperEndpointLocks,
) {
  const next = {
    url: typed.url.trim(),
    model: typed.model.trim(),
    streamingUrl: typed.streamingUrl.trim(),
  };
  // An empty URL cannot be saved, but nothing typed yet is no mistake to point at.
  const urlInvalid = next.url !== "" && !isUrl(next.url);
  const streamingUrlInvalid = !isStreamingUrl(next.streamingUrl);
  return {
    urlInvalid,
    streamingUrlInvalid,
    valid: next.url !== "" && !urlInvalid && !streamingUrlInvalid && isModel(next.model),
    changed:
      next.url !== saved.url ||
      next.model !== saved.model ||
      next.streamingUrl !== saved.streamingUrl,
    patch: unlockedWhisperEndpointPatch(locks, next),
  };
}

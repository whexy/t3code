import { translatableMessage } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react-native";

import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type VoiceStreamingSession,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import type { SpeechUpload } from "@t3tools/shared/speech";

export function createEnvironmentTranscriber(input: {
  readonly canSend: () => boolean;
  /** The recorder must know whether audio streams before it starts, so capture waits for `prepare`. */
  readonly mayStream?: boolean;
  readonly prepare: (
    signal: AbortSignal,
  ) => Promise<{ readonly locale: string; readonly streaming?: VoiceStreamingSession }>;
  readonly readM4a?: ((path: string) => Promise<Uint8Array>) | undefined;
  readonly decode: (uri: string) => Promise<Uint8Array>;
  readonly upload: (pcm: SpeechUpload, signal: AbortSignal) => Promise<string>;
}): VoiceTranscriber {
  function check(signal: AbortSignal) {
    throwIfVoiceTranscriptionAborted(signal);
    if (!input.canSend()) {
      throw new VoiceTranscriptionError({
        code: "cancelled",
        ...translatableMessage(msg("Your transcription choice changed.")),
      });
    }
  }
  return {
    async prepare({ signal }) {
      check(signal);
      let locale = "auto";
      const ready = input.prepare(signal).then((resolved) => {
        check(signal);
        locale = resolved.locale;
        return resolved.streaming;
      });
      void ready.catch(() => {});
      const streaming = input.mayStream ? await ready : undefined;
      return {
        get locale() {
          return locale;
        },
        streaming,
        async start(_uri, { signal }) {
          await ready;
          check(signal);
          return null;
        },
        async transcribe(uri, { signal }) {
          await ready;
          check(signal);
          const m4a = uri.endsWith(".m4a") ? input.readM4a : undefined;
          const decoded = await (m4a ?? input.decode)(uri);
          check(signal);
          if (!decoded.length || (!m4a && decoded.length % 2)) {
            throw new VoiceTranscriptionError({
              code: "transcription-failed",
              ...translatableMessage(msg("This recording couldn’t be read. Try recording again.")),
            });
          }
          const text = await input.upload(m4a ? { m4a: decoded } : { s16le: decoded }, signal);
          check(signal);
          return text;
        },
      };
    },
  };
}

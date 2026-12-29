import { translatableError, translatableMessage } from "@t3tools/client-runtime/errors";
import {
  throwIfVoiceTranscriptionAborted,
  type VoiceRecorder,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import { msg } from "gt-react-native";

import type { LazyVoiceRecorder } from "./lazyVoiceRecorder";

const SAMPLE_RATE = 16_000;

export type NativePcmBuffer = {
  readonly data: ArrayBuffer;
  readonly sampleRate: number;
  readonly channels: number;
};

/** Expo Audio's AudioStream, created for 16 kHz mono float32. */
export interface NativePcmStream {
  start(): Promise<void>;
  stop(): void;
  addListener(
    eventName: "audioStreamBuffer",
    listener: (buffer: NativePcmBuffer) => void,
  ): { remove(): void };
  release(): void;
}

export type CaptureStatus = {
  readonly isRecording: boolean;
  readonly durationMillis: number;
  readonly metering?: number | undefined;
};

/**
 * Records to a file, unless the prepared transcription streams: then microphone PCM goes to the
 * live session and nothing is written. The stream ignores the preferred-microphone order.
 */
export function createPcmStreamCapture<TState extends CaptureStatus>(input: {
  readonly fileRecorder: LazyVoiceRecorder<TState>;
  readonly createStream: () => NativePcmStream;
  readonly onError: (failure: ReturnType<typeof translatableMessage>) => void;
}) {
  // Taken by the next recording, so one that skips transcription (raw audio) records to a file.
  let prepared:
    | { readonly feed: ((pcm: Float32Array) => void) | undefined; readonly signal: AbortSignal }
    | undefined;
  let live: ((pcm: Float32Array) => void) | undefined;
  let stream: NativePcmStream | null = null;
  let subscription: { remove(): void } | null = null;
  let capturing = false;
  let samples = 0;
  let metering: number | undefined;

  const releaseStream = () => {
    capturing = false;
    subscription?.remove();
    subscription = null;
    const released = stream;
    stream = null;
    if (!released) return;
    try {
      released.stop();
    } finally {
      released.release();
    }
  };

  const fail = (failure: ReturnType<typeof translatableMessage>) => {
    releaseStream();
    input.onError(failure);
  };

  const recorder: VoiceRecorder & {
    getStatus(): CaptureStatus | null;
    release(): void;
  } = {
    get uri() {
      return live ? null : input.fileRecorder.uri;
    },
    async prepareToRecordAsync(signal) {
      releaseStream();
      // A start that ended before it reached the recorder leaves its feed behind, aborted.
      live = prepared?.signal.aborted ? undefined : prepared?.feed;
      prepared = undefined;
      const sink = live;
      if (!sink) return input.fileRecorder.prepareToRecordAsync(signal);
      samples = 0;
      metering = undefined;
      const next = input.createStream();
      stream = next;
      subscription = next.addListener("audioStreamBuffer", (buffer) => {
        if (stream !== next || !capturing) return;
        if (buffer.sampleRate !== SAMPLE_RATE || buffer.channels !== 1) {
          fail(
            translatableMessage(msg("This microphone can’t stream audio for live transcription.")),
          );
          return;
        }
        const pcm = new Float32Array(buffer.data);
        let peak = 0;
        for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
        metering = peak > 0 ? 20 * Math.log10(peak) : -160;
        samples += pcm.length;
        sink(pcm);
      });
      try {
        await next.start();
        if (signal) throwIfVoiceTranscriptionAborted(signal);
      } catch (error) {
        if (stream === next) releaseStream();
        throw error;
      }
    },
    record() {
      if (!live) return input.fileRecorder.record();
      if (!stream) throw translatableError(msg("The voice recorder isn’t ready. Try again."));
      capturing = true;
    },
    async stop() {
      if (stream) releaseStream();
      else await input.fileRecorder.stop();
    },
    getStatus() {
      if (!stream) return input.fileRecorder.getStatus();
      return { isRecording: capturing, durationMillis: (samples / SAMPLE_RATE) * 1_000, metering };
    },
    release() {
      releaseStream();
      input.fileRecorder.release();
    },
  };

  return {
    recorder,
    /** Every transcription goes through here so the recorder knows whether it streams. */
    transcriber: (transcriber: VoiceTranscriber): VoiceTranscriber => ({
      prepare: async (options) => {
        prepared = undefined;
        const transcription = await transcriber.prepare(options);
        prepared = { feed: transcription.streaming?.feed, signal: options.signal };
        return transcription;
      },
    }),
  };
}

import type { PreparedVoiceTranscription } from "@t3tools/client-runtime/voice-input";
import { expect, it, vi } from "vite-plus/test";

import type { LazyVoiceRecorder } from "./lazyVoiceRecorder";
import {
  createPcmStreamCapture,
  type CaptureStatus,
  type NativePcmBuffer,
} from "./pcmStreamCapture";

function setup() {
  const fileRecorder = {
    uri: "file:///voice.m4a",
    prepareToRecordAsync: vi.fn(async () => {}),
    record: vi.fn(),
    stop: vi.fn(async () => {}),
    getStatus: vi.fn((): CaptureStatus | null => null),
    release: vi.fn(),
  } satisfies LazyVoiceRecorder<CaptureStatus>;
  let emit: (buffer: NativePcmBuffer) => void = () => {};
  const stream = {
    start: vi.fn(async () => {}),
    stop: vi.fn(),
    release: vi.fn(),
    addListener: vi.fn((_event: "audioStreamBuffer", listener: (b: NativePcmBuffer) => void) => {
      emit = listener;
      return { remove: vi.fn() };
    }),
  };
  const onError = vi.fn();
  const capture = createPcmStreamCapture({
    fileRecorder,
    createStream: () => stream,
    onError,
  });
  const prepare = (prepared: PreparedVoiceTranscription, signal = new AbortController().signal) =>
    capture.transcriber({ prepare: async () => prepared }).prepare({ signal });
  const buffer = (samples: number[], sampleRate = 16_000): NativePcmBuffer => ({
    data: new Float32Array(samples).buffer,
    sampleRate,
    channels: 1,
  });
  return {
    capture,
    fileRecorder,
    stream,
    onError,
    prepare,
    buffer,
    emit: (b: NativePcmBuffer) => emit(b),
  };
}

it("records to a file unless the transcription streams, then feeds PCM only while recording", async () => {
  const { capture, fileRecorder, stream, prepare, buffer, emit } = setup();
  await prepare({ locale: "en", transcribe: async () => "" });
  await capture.recorder.prepareToRecordAsync();
  expect(fileRecorder.prepareToRecordAsync).toHaveBeenCalledOnce();
  expect(stream.start).not.toHaveBeenCalled();
  expect(capture.recorder.uri).toBe("file:///voice.m4a");

  const feed = vi.fn();
  await prepare({ locale: "en", transcribe: async () => "", streaming: { feed, finish: vi.fn() } });
  await capture.recorder.prepareToRecordAsync();
  expect(stream.start).toHaveBeenCalledOnce();
  expect(capture.recorder.uri).toBeNull();
  emit(buffer([0.5]));
  expect(feed).not.toHaveBeenCalled();
  capture.recorder.record();
  emit(buffer([0.5, -0.25]));
  expect(Array.from(feed.mock.lastCall![0] as Float32Array)).toEqual([0.5, -0.25]);
  expect(capture.recorder.getStatus()).toMatchObject({ isRecording: true });

  await capture.recorder.stop();
  expect(stream.stop).toHaveBeenCalledOnce();
  expect(stream.release).toHaveBeenCalledOnce();
  expect(fileRecorder.stop).not.toHaveBeenCalled();
});

it("records raw audio to a file after a streaming start was cancelled", async () => {
  const { capture, fileRecorder, stream, prepare } = setup();
  const cancelled = new AbortController();
  await prepare(
    {
      locale: "en",
      transcribe: async () => "",
      streaming: { feed: vi.fn(), finish: vi.fn() },
    },
    cancelled.signal,
  );
  cancelled.abort();
  await capture.recorder.prepareToRecordAsync();
  expect(fileRecorder.prepareToRecordAsync).toHaveBeenCalledOnce();
  expect(stream.start).not.toHaveBeenCalled();
  expect(capture.recorder.uri).toBe("file:///voice.m4a");
});

it("fails on audio it cannot stream", async () => {
  const { capture, stream, onError, prepare, buffer, emit } = setup();
  const feed = vi.fn();
  await prepare({ locale: "en", transcribe: async () => "", streaming: { feed, finish: vi.fn() } });
  await capture.recorder.prepareToRecordAsync();
  capture.recorder.record();
  emit(buffer([0.1], 48_000));
  expect(onError).toHaveBeenCalledWith(
    expect.objectContaining({
      message: "This microphone can’t stream audio for live transcription.",
    }),
  );
  expect(stream.release).toHaveBeenCalledOnce();
  expect(feed).not.toHaveBeenCalled();
});

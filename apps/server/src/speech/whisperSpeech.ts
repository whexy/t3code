import type { CloudSpeechWhisperEndpoint } from "@t3tools/contracts/settings";
import type { SpeechTranscriptionOptions } from "@t3tools/contracts/speech";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { speechRecognitionWords } from "./customWords.ts";

export const whisperPrompt = (options: SpeechTranscriptionOptions) =>
  speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  ).join(", ");

/**
 * An OpenAI Whisper-compatible `POST /v1/audio/transcriptions` request. Whisper takes vocabulary
 * only as a free-text `prompt`, so hints and dictionary terms travel as a comma-separated list.
 */
export function whisperSpeechRequest(
  endpoint: CloudSpeechWhisperEndpoint,
  audio: File,
  language: string,
  options: SpeechTranscriptionOptions,
) {
  const form = new FormData();
  form.set("model", endpoint.model);
  form.set("response_format", "json");
  if (language !== "auto") form.set("language", language);
  const prompt = whisperPrompt(options);
  if (prompt) form.set("prompt", prompt);
  form.set("file", audio);
  return HttpClientRequest.post(endpoint.url).pipe(HttpClientRequest.bodyFormData(form));
}

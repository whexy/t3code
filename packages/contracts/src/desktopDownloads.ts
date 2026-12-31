import * as Schema from "effect/Schema";

export const DesktopDownloadSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** `interrupted` lost its connection and can resume; `failed` cannot. */
  status: Schema.Literals(["running", "paused", "interrupted", "completed", "failed"]),
  receivedBytes: Schema.Number,
  /** 0 while the size is unknown. */
  totalBytes: Schema.Number,
});
export type DesktopDownload = typeof DesktopDownloadSchema.Type;

export const DesktopDownloadStartInputSchema = Schema.Struct({
  url: Schema.String,
  name: Schema.String,
});
export type DesktopDownloadStartInput = typeof DesktopDownloadStartInputSchema.Type;

export const DesktopDownloadStartResultSchema = Schema.Literals([
  "started",
  "cancelled",
  "failed",
  "web-page",
]);
export type DesktopDownloadStartResult = typeof DesktopDownloadStartResultSchema.Type;

export const DesktopDownloadControlInputSchema = Schema.Struct({
  id: Schema.String,
  /** `remove` cancels a download that is not finished, and clears one that is. */
  action: Schema.Literals(["pause", "resume", "remove", "reveal"]),
});
export type DesktopDownloadControlInput = typeof DesktopDownloadControlInputSchema.Type;

export interface DesktopDownloadsBridge {
  /** Asks where to save, and settles once the user chose or the request failed. */
  start: (input: DesktopDownloadStartInput) => Promise<DesktopDownloadStartResult>;
  control: (input: DesktopDownloadControlInput) => Promise<void>;
  list: () => Promise<readonly DesktopDownload[]>;
  onChange: (listener: (downloads: readonly DesktopDownload[]) => void) => () => void;
}

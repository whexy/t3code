import {
  type DesktopDownload,
  DesktopDownloadControlInputSchema,
  DesktopDownloadSchema,
  DesktopDownloadStartInputSchema,
  type DesktopDownloadStartResult,
  DesktopDownloadStartResultSchema,
} from "@t3tools/contracts/desktopDownloads";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../channels.ts";
import { DesktopIpc, makeIpcMethod } from "../DesktopIpc.ts";
import { copiedFileName } from "./copyFilePaths.ts";

// A download that ends sooner needs no progress; the user just chose where it went.
const SHOW_AFTER = "500 millis";
const COMPLETED_VISIBLE_FOR = "8 seconds";

interface PendingStart {
  readonly savePath: string;
  readonly settle: (result: DesktopDownloadStartResult) => void;
}

interface TrackedDownload {
  readonly item: Electron.DownloadItem;
  readonly savePath: string;
  ended: "completed" | "failed" | null;
  shown: boolean;
}

function describe(id: string, download: TrackedDownload, name: string): DesktopDownload {
  const { item, ended } = download;
  const status =
    ended ??
    (item.isPaused() ? "paused" : item.getState() === "interrupted" ? "interrupted" : "running");
  return {
    id,
    name,
    status,
    receivedBytes: item.getReceivedBytes(),
    totalBytes: item.getTotalBytes(),
  };
}

/** Saves files straight to disk through Chromium's downloads, which can pause and reconnect. */
export const installDownloads = Effect.fn("desktop.ipc.downloads.install")(function* () {
  const ipc = yield* DesktopIpc;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const { path, platform } = yield* DesktopEnvironment.DesktopEnvironment;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());

  const sessions = new WeakSet<Electron.Session>();
  const pendingStarts = new Map<string, PendingStart[]>();
  const downloads = new Map<string, TrackedDownload>();
  let nextId = 0;
  let lastDirectory: string | null = null;

  const list = () =>
    [...downloads]
      .filter(([, download]) => download.shown)
      .map(([id, download]) => describe(id, download, path.basename(download.savePath)));
  const publish = () =>
    void runFork(electronWindow.sendAll(IpcChannels.DOWNLOADS_CHANGED_CHANNEL, list()));
  const later = (delay: typeof SHOW_AFTER | typeof COMPLETED_VISIBLE_FOR, run: () => void) =>
    void runFork(Effect.sync(run).pipe(Effect.delay(delay)));

  const track = (item: Electron.DownloadItem, { savePath, settle }: PendingStart) => {
    const id = String(nextId++);
    const download: TrackedDownload = { item, savePath, ended: null, shown: false };
    item.setSavePath(savePath);
    downloads.set(id, download);
    later(SHOW_AFTER, () => {
      if (downloads.get(id) !== download || download.shown) return;
      download.shown = true;
      publish();
    });
    let started = false;
    item.on("updated", () => {
      // A request that is refused ends without an update.
      started = true;
      settle("started");
      if (download.shown) publish();
    });
    item.once("done", (_event, state) => {
      const completed = state === "completed";
      settle(completed ? "started" : state === "cancelled" ? "cancelled" : "failed");
      // The page reports a refused request itself.
      if (state === "cancelled" || (completed ? !download.shown : !started)) {
        if (downloads.delete(id) && download.shown) publish();
        return;
      }
      if (!downloads.has(id)) return;
      download.ended = completed ? "completed" : "failed";
      download.shown = true;
      publish();
      if (completed) {
        later(COMPLETED_VISIBLE_FOR, () => {
          if (downloads.delete(id)) publish();
        });
      }
    });
  };

  const watchSession = (session: Electron.Session) => {
    if (sessions.has(session)) return;
    sessions.add(session);
    session.on("will-download", (event, item) => {
      const url = item.getURLChain()[0] ?? item.getURL();
      const waiting = pendingStarts.get(url);
      const start = waiting?.shift();
      if (waiting?.length === 0) pendingStarts.delete(url);
      if (!start) return;
      // An expired link answers with a sign-in page. T3 never serves a file for download as HTML.
      if (item.getMimeType() === "text/html") {
        event.preventDefault();
        start.settle("web-page");
        return;
      }
      track(item, start);
    });
  };

  yield* ipc.handle(
    makeIpcMethod({
      channel: IpcChannels.DOWNLOADS_START_CHANNEL,
      payload: DesktopDownloadStartInputSchema,
      result: DesktopDownloadStartResultSchema,
      handler: Effect.fn("desktop.ipc.downloads.start")(function* (input) {
        const window = yield* electronWindow.main;
        const url = URL.parse(input.url);
        if (Option.isNone(window) || !url || !/^https?:$/.test(url.protocol)) return "failed";
        // Asked before the request: Electron's own dialog also opens for one that then fails.
        const choice = yield* Effect.promise(() =>
          Electron.dialog.showSaveDialog(window.value, {
            defaultPath: path.join(
              lastDirectory ?? Electron.app.getPath("downloads"),
              copiedFileName(input.name, platform),
            ),
          }),
        );
        if (choice.canceled || !choice.filePath) return "cancelled";
        const savePath = choice.filePath;
        lastDirectory = path.dirname(savePath);
        const { webContents } = window.value;
        watchSession(webContents.session);
        return yield* Effect.promise(
          () =>
            new Promise<DesktopDownloadStartResult>((settle) => {
              const start = { savePath, settle };
              const waiting = pendingStarts.get(url.href);
              if (waiting) waiting.push(start);
              else pendingStarts.set(url.href, [start]);
              webContents.downloadURL(url.href);
            }),
        );
      }),
    }),
  );
  yield* ipc.handle(
    makeIpcMethod({
      channel: IpcChannels.DOWNLOADS_LIST_CHANNEL,
      payload: Schema.Void,
      result: Schema.Array(DesktopDownloadSchema),
      handler: () => Effect.sync(list),
    }),
  );
  yield* ipc.handle(
    makeIpcMethod({
      channel: IpcChannels.DOWNLOADS_CONTROL_CHANNEL,
      payload: DesktopDownloadControlInputSchema,
      result: Schema.Void,
      handler: ({ id, action }) =>
        Effect.sync(() => {
          const download = downloads.get(id);
          if (!download) return;
          const { item, ended, savePath } = download;
          if (action === "reveal") return Electron.shell.showItemInFolder(savePath);
          if (action === "remove") {
            downloads.delete(id);
            if (ended === null) item.cancel();
          } else if (ended === null) {
            if (action === "pause") item.pause();
            else item.resume();
          }
          publish();
        }),
    }),
  );
});

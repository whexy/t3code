import type {
  DesktopDownload,
  DesktopDownloadControlInput,
} from "@t3tools/contracts/desktopDownloads";
import { useGT } from "gt-react";
import { FolderOpenIcon, PauseIcon, PlayIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { create } from "zustand";

import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

const TOAST_ID = "desktop-downloads";

function DownloadButton(props: {
  readonly id: string;
  readonly action: DesktopDownloadControlInput["action"];
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={props.label}
          onClick={() =>
            void window.desktopBridge?.downloads?.control({ id: props.id, action: props.action })
          }
        />
      }
      label={props.label}
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

function DownloadRow({ download }: { readonly download: DesktopDownload }) {
  const gt = useGT();
  const { id, name, status, receivedBytes, totalBytes } = download;
  const ended = status === "completed" || status === "failed";
  const percent = totalBytes > 0 ? Math.floor((receivedBytes / totalBytes) * 100) : null;
  const size =
    status === "completed" || percent === null
      ? formatBytes(receivedBytes)
      : `${formatBytes(receivedBytes)} / ${formatBytes(totalBytes)}`;
  return (
    <li className="flex min-w-0 items-center gap-1">
      <div className="min-w-0 flex-1 pr-1">
        <SharedTooltipTrigger
          render={<div className="truncate font-medium text-popover-foreground" dir="auto" />}
          label={name}
        >
          {name}
        </SharedTooltipTrigger>
        {ended ? null : (
          <div
            role="progressbar"
            aria-label={gt`${{ name }} download progress`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? undefined}
            className="my-1 h-1 overflow-hidden rounded-full bg-muted forced-colors:border"
          >
            <div
              className={cn(
                "h-full bg-primary forced-colors:bg-[Highlight]",
                status !== "running" && "opacity-40",
              )}
              style={{ width: `${percent ?? 0}%` }}
            />
          </div>
        )}
        <div className="truncate text-xs text-muted-foreground tabular-nums">
          {status === "failed" ? (
            <span role="alert" className="text-destructive">{gt`Download failed`}</span>
          ) : status === "interrupted" ? (
            <span role="alert" className="text-destructive">{gt`Connection lost`}</span>
          ) : (
            size
          )}
        </div>
      </div>
      {status === "running" ? (
        <DownloadButton id={id} action="pause" label={gt`Pause`}>
          <PauseIcon />
        </DownloadButton>
      ) : status === "completed" ? (
        <DownloadButton id={id} action="reveal" label={gt`Show in folder`}>
          <FolderOpenIcon />
        </DownloadButton>
      ) : status === "failed" ? null : (
        <DownloadButton id={id} action="resume" label={gt`Resume`}>
          <PlayIcon />
        </DownloadButton>
      )}
      <DownloadButton id={id} action="remove" label={ended ? gt`Dismiss` : gt`Cancel`}>
        <XIcon />
      </DownloadButton>
    </li>
  );
}

const useDownloads = create<readonly DesktopDownload[]>(() => []);

function DownloadList() {
  const downloads = useDownloads();
  return (
    <ul className="flex max-h-64 min-w-0 flex-1 flex-col gap-2 overflow-y-auto">
      {downloads.map((download) => (
        <DownloadRow key={download.id} download={download} />
      ))}
    </ul>
  );
}

/** One toast lists every download, so toasts that arrive later cannot push some of them out. */
export function DesktopDownloadsToast() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the desktop app's downloads, which outlive a page reload
  useEffect(() => {
    const bridge = window.desktopBridge?.downloads;
    if (!bridge) return;
    let open = false;
    let changed = false;
    const show = (downloads: readonly DesktopDownload[]) => {
      useDownloads.setState(downloads, true);
      if (open === downloads.length > 0) return;
      open = !open;
      if (open) {
        toastManager.add({ id: TOAST_ID, timeout: 0, data: { customBody: <DownloadList /> } });
      } else {
        toastManager.close(TOAST_ID);
      }
    };
    const unsubscribe = bridge.onChange((downloads) => {
      changed = true;
      show(downloads);
    });
    void bridge.list().then((downloads) => {
      if (!changed) show(downloads);
    });
    return () => {
      changed = true;
      unsubscribe();
      toastManager.close(TOAST_ID);
    };
  }, []);

  return null;
}

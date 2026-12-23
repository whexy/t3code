import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadTip } from "@t3tools/contracts/orchestrationV2";
import { ChevronDownIcon, PinIcon, TriangleAlertIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useId, useState } from "react";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { ScrollArea } from "../ui/scroll-area";
import { useChatCanvas } from "./ChatCanvasContext";

const tone = {
  note: "text-blue-600 dark:text-blue-400",
  tip: "text-emerald-600 dark:text-emerald-400",
  important: "text-violet-600 dark:text-violet-400",
  warning: "text-warning-foreground",
  caution: "text-destructive",
};

interface PinnedTipProps {
  tip: ThreadTip;
  threadRef: ScopedThreadRef;
  cwd: string | undefined;
}

function TipIcon({ level }: { level: ThreadTip["level"] }) {
  const Icon = level === "warning" || level === "caution" ? TriangleAlertIcon : PinIcon;
  return <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${tone[level]}`} />;
}

function TipTitle({ tip, id, className }: { tip: ThreadTip; id?: string; className: string }) {
  const gt = useGT();
  const severity =
    tip.level === "warning" ? gt`Warning` : tip.level === "caution" ? gt`Caution` : null;
  return (
    <span id={id} className={className}>
      {severity ? <span className="sr-only">{severity}: </span> : null}
      {tip.title}
    </span>
  );
}

function TipBody({ tip, threadRef, cwd }: PinnedTipProps) {
  return (
    <ChatMarkdown text={tip.body} cwd={cwd} threadRef={threadRef} parseRawHtml={false} lineBreaks />
  );
}

/** The tip above the composer, while there is no room for it under the thread details card. */
export function PinnedTip(props: PinnedTipProps) {
  const { tip } = props;
  const [expanded, setExpanded] = useState(true);
  if (useChatCanvas()?.tipRail) return null;
  return (
    <div className="pointer-events-auto mb-2 overflow-hidden rounded-2xl border border-border bg-background shadow-xs">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-start gap-2 px-3 py-2 text-left text-sm font-medium hover:bg-muted/50 focus-visible:-outline-offset-2"
      >
        <TipIcon level={tip.level} />
        <TipTitle
          tip={tip}
          className={expanded ? "min-w-0 flex-1 wrap-anywhere" : "min-w-0 flex-1 truncate"}
        />
        <ChevronDownIcon
          aria-hidden
          className={`mt-0.5 size-4 shrink-0 text-muted-foreground ${expanded ? "rotate-180" : ""}`}
        />
      </button>
      {expanded ? (
        <div className="max-h-[20dvh] overflow-y-auto overscroll-contain pr-3 pb-2.5 pl-9 text-sm wrap-anywhere">
          <TipBody {...props} />
        </div>
      ) : null}
    </div>
  );
}

/** The tip in the space under the inline thread details card. */
export function RailPinnedTip(props: PinnedTipProps) {
  const { tip } = props;
  const titleId = useId();
  const canvas = useChatCanvas();
  if (!canvas?.tipRail) return null;
  return (
    <aside
      aria-labelledby={titleId}
      className={cn(
        "dropdown-glass absolute isolate z-10 grid grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl",
        // Moves with the details card when the find bar opens or closes.
        canvas.detailsCardTopInset > 0 &&
          "transition-[top] duration-150 ease-out motion-reduce:transition-none",
      )}
      style={canvas.tipRail}
    >
      <ScrollArea scrollFade observeContent className="min-h-0">
        <div className="px-4.5 py-3.5 text-sm wrap-anywhere">
          <div className="mb-2.5 flex items-start gap-2.5 font-medium text-foreground">
            <TipIcon level={tip.level} />
            <TipTitle id={titleId} tip={tip} className="min-w-0 flex-1" />
          </div>
          <TipBody {...props} />
        </div>
      </ScrollArea>
    </aside>
  );
}

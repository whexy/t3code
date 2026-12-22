import type { ScopedThreadRef, ThreadTip } from "@t3tools/contracts";
import { ChevronDownIcon, PinIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import ChatMarkdown from "../ChatMarkdown";

const tone = {
  note: "text-blue-600 dark:text-blue-400",
  tip: "text-emerald-600 dark:text-emerald-400",
  important: "text-violet-600 dark:text-violet-400",
  warning: "text-warning-foreground",
  caution: "text-destructive",
};

export function PinnedTip({
  tip,
  threadRef,
  cwd,
}: {
  tip: ThreadTip;
  threadRef: ScopedThreadRef;
  cwd: string | undefined;
}) {
  const [expanded, setExpanded] = useState(true);
  const Icon = tip.level === "warning" || tip.level === "caution" ? TriangleAlertIcon : PinIcon;
  return (
    <div className="pointer-events-auto mb-2 overflow-hidden rounded-xl border border-border bg-background shadow-xs">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium hover:bg-muted/50 focus-visible:-outline-offset-2"
      >
        <Icon aria-hidden className={`size-4 shrink-0 ${tone[tip.level]}`} />
        <span className={expanded ? "min-w-0 flex-1 wrap-anywhere" : "min-w-0 flex-1 truncate"}>
          {tip.title}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={`size-4 text-muted-foreground ${expanded ? "rotate-180" : ""}`}
        />
      </button>
      {expanded ? (
        <div className="max-h-[20dvh] overflow-y-auto overscroll-contain pr-3 pb-2.5 pl-9 text-sm wrap-anywhere">
          <ChatMarkdown
            text={tip.body}
            cwd={cwd}
            threadRef={threadRef}
            parseRawHtml={false}
            lineBreaks
          />
        </div>
      ) : null}
    </div>
  );
}

import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { resolveSidebarThreadStatus, TopStatusIcon } from "../sidebar/SidebarThreadRow";

/**
 * A member's status as its sidebar row shows it, without wake tracking: these rows have no snooze
 * controls.
 */
export function SuperThreadStatus(props: { readonly thread: EnvironmentThreadShell }) {
  const { thread } = props;
  const gt = useGT();
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const { topStatus } = resolveSidebarThreadStatus(
    thread,
    resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    null,
    gt,
  );
  if (topStatus === null) return null;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-xs font-medium",
        topStatus.className,
      )}
    >
      <TopStatusIcon icon={topStatus.icon} className="size-3" />
      {topStatus.label}
    </span>
  );
}

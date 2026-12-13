/* oxlint-disable t3code/no-untranslated-copy -- fork-only super thread UI, English until translated */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  HandIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
  UnplugIcon,
  UserRoundIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";

type SuperThreadRowStatus =
  | "connecting"
  | "reconnecting"
  | "offline"
  | "setting-up"
  | "goal"
  | "working"
  | "waiting"
  | "approval"
  | "input"
  | "action"
  | "request"
  | "limited"
  | "failed"
  | "done"
  | null;

/**
 * The sidebar row's status label, mirrored rather than shared so the fork leaves that upstream
 * row alone. Wake tracking is left out: these rows have no snooze controls.
 */
function resolveSuperThreadRowStatus(
  thread: EnvironmentThreadShell,
  isUnread: boolean,
): SuperThreadRowStatus {
  const status = resolveThreadListStatus(thread);
  switch (status) {
    case "preparing":
      return "setting-up";
    case "working":
      return thread.goal?.status === "active" ? "goal" : "working";
    case "ready":
      return isUnread ? "done" : null;
    default:
      return status;
  }
}

// The sidebar row's status words, icons and colors, without its motion.
const STATUS_PRESENTATION: Record<
  NonNullable<SuperThreadRowStatus>,
  { readonly label: string; readonly icon: typeof CircleCheckIcon; readonly className: string }
> = {
  connecting: { label: "Connecting", icon: UnplugIcon, className: "text-muted-foreground" },
  reconnecting: { label: "Reconnecting", icon: UnplugIcon, className: "text-muted-foreground" },
  offline: { label: "Offline", icon: UnplugIcon, className: "text-muted-foreground" },
  "setting-up": { label: "Setting up", icon: CircleDashedIcon, className: "text-info-foreground" },
  goal: { label: "Goal", icon: CircleDashedIcon, className: "text-info-foreground" },
  working: { label: "Working", icon: CircleDashedIcon, className: "text-info-foreground" },
  waiting: { label: "Waiting", icon: CircleDotDashedIcon, className: "text-muted-foreground" },
  approval: { label: "Approval", icon: ShieldQuestionIcon, className: "text-warning-foreground" },
  input: {
    label: "Input",
    icon: MessageCircleQuestionIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  action: {
    label: "Needs you",
    icon: HandIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  request: { label: "Request", icon: UserRoundIcon, className: "text-guest-foreground" },
  limited: { label: "Limited", icon: CircleAlertIcon, className: "text-warning-foreground" },
  failed: { label: "Failed", icon: CircleAlertIcon, className: "text-error-foreground" },
  done: { label: "Done", icon: CircleCheckIcon, className: "text-success-foreground" },
};

/** A member's status, read the way the sidebar's own row reads it. */
export function SuperThreadStatus(props: { readonly thread: EnvironmentThreadShell }) {
  const key = scopedThreadKey(scopeThreadRef(props.thread.environmentId, props.thread.id));
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const isUnread = hasUnseenCompletion({
    ...props.thread,
    lastVisitedAt: resolveThreadLastVisitedAt(props.thread.lastVisitedAt, localLastVisitedAt),
  });
  const status = resolveSuperThreadRowStatus(props.thread, isUnread);
  if (status === null) return null;
  const { label, icon: Icon, className } = STATUS_PRESENTATION[status];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-medium", className)}>
      <Icon aria-hidden className="size-3 shrink-0" />
      {label}
    </span>
  );
}

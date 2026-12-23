import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { msg, useMessages, type Msg } from "gt-react";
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
  {
    readonly label: string | Msg;
    readonly icon: typeof CircleCheckIcon;
    readonly className: string;
  }
> = {
  connecting: {
    label: msg({ context: "connection status" })`Connecting`,
    icon: UnplugIcon,
    className: "text-muted-foreground",
  },
  reconnecting: {
    label: msg({ context: "connection status" })`Reconnecting`,
    icon: UnplugIcon,
    className: "text-muted-foreground",
  },
  offline: {
    label: msg({ context: "connection status" })`Offline`,
    icon: UnplugIcon,
    className: "text-muted-foreground",
  },
  "setting-up": {
    label: msg({ context: "thread status, its workspace is being set up" })`Setting up`,
    icon: CircleDashedIcon,
    className: "text-info-foreground",
  },
  goal: {
    label: msg({ context: "thread status: working on a goal" })`Goal`,
    icon: CircleDashedIcon,
    className: "text-info-foreground",
  },
  working: {
    label: msg({ context: "thread status" })`Working`,
    icon: CircleDashedIcon,
    className: "text-info-foreground",
  },
  waiting: {
    label: msg({ context: "thread status" })`Waiting`,
    icon: CircleDotDashedIcon,
    className: "text-muted-foreground",
  },
  approval: {
    label: msg({ context: "thread status: needs approval" })`Approval`,
    icon: ShieldQuestionIcon,
    className: "text-warning-foreground",
  },
  input: {
    label: msg({ context: "thread status: needs user input" })`Input`,
    icon: MessageCircleQuestionIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  action: {
    label: msg({
      context: "thread status, the agent waits until the user does something outside the thread",
    })`Needs you`,
    icon: HandIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  request: {
    label: msg({ context: "thread status: guest request" })`Request`,
    icon: UserRoundIcon,
    className: "text-guest-foreground",
  },
  limited: {
    label: msg({ context: "thread status: usage limited" })`Limited`,
    icon: CircleAlertIcon,
    className: "text-warning-foreground",
  },
  failed: {
    label: msg({ context: "thread status" })`Failed`,
    icon: CircleAlertIcon,
    className: "text-error-foreground",
  },
  done: {
    label: msg({ context: "thread status" })`Done`,
    icon: CircleCheckIcon,
    className: "text-success-foreground",
  },
};

/** A member's status, read the way the sidebar's own row reads it. */
export function SuperThreadStatus(props: { readonly thread: EnvironmentThreadShell }) {
  const m = useMessages();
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
      {m(label)}
    </span>
  );
}

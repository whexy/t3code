import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { STATUS_LABEL_BY_STATUS } from "../threads/thread-list-items";
import {
  resolveThreadListStatus,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";

const DONE = {
  label: msg({ context: "thread status, turn finished" })`Done`,
  icon: "checkmark.circle",
  className: "text-adaptive-emerald-700-300",
  iconTintClassName: "accent-adaptive-emerald-700-300",
} as const;

const SETTLED = {
  label: msg({ context: "thread state" })`Settled`,
  icon: "checkmark",
  className: "text-foreground-muted",
  iconTintClassName: "accent-foreground-muted",
} as const;

/** The list row's status words and icons, without its timers and wake tracking. Done lasts until seen. */
export function SuperThreadStatus(props: {
  readonly thread: EnvironmentThreadShell;
  readonly className?: string;
}) {
  const { thread } = props;
  const gt = useGT();
  const m = useMessages();
  const status = resolveThreadListStatus(thread);
  const presentation =
    thread.settledOverride === "settled"
      ? SETTLED
      : status === "ready"
        ? threadHasUnseenCompletion(thread)
          ? DONE
          : null
        : STATUS_LABEL_BY_STATUS[status];
  if (!presentation) return null;
  const label =
    presentation.label === null
      ? status === "waiting"
        ? gt({ context: "thread status" })`Waiting`
        : gt({ context: "thread status" })`Working`
      : m(presentation.label);
  return (
    <View className={cn("shrink-0 flex-row items-center gap-1", props.className)}>
      <SymbolView
        name={presentation.icon}
        size={11}
        tintColorClassName={presentation.iconTintClassName}
        type="monochrome"
      />
      <Text className={cn("text-xs font-t3-medium", presentation.className)}>{label}</Text>
    </View>
  );
}

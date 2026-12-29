import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { threadRowStatusLabel } from "../threads/thread-list-items";
import {
  resolveThreadListRowStatus,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";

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
  const m = useMessages();
  const status = resolveThreadListRowStatus(thread);
  const presentation =
    thread.settledOverride === "settled"
      ? SETTLED
      : threadRowStatusLabel(status, {
          goalActive: thread.goal?.status === "active",
          unread: status === "ready" && threadHasUnseenCompletion(thread),
        });
  if (!presentation) return null;
  return (
    <View className={cn("shrink-0 flex-row items-center gap-1", props.className)}>
      <SymbolView
        name={presentation.icon}
        size={11}
        tintColorClassName={presentation.iconTintClassName}
        type="monochrome"
      />
      <Text className={cn("text-xs font-t3-medium", presentation.className)}>
        {m(presentation.label)}
      </Text>
    </View>
  );
}

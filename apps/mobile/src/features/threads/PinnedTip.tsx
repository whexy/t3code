import type { ScopedThreadRef } from "@t3tools/contracts";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { ThreadDisclosureChevron } from "./thread-work-log";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { ThreadCardMarkdown } from "./PendingUserInputCard";

export function PinnedTip({
  threadRef,
  workspaceRoot,
}: {
  threadRef: ScopedThreadRef;
  workspaceRoot: string | null;
}) {
  const tip = useQuietThreadStructure(threadRef)?.projection.thread.tip;
  const [expanded, setExpanded] = useState(false);
  if (!tip) return null;
  const color =
    tip.level === "caution"
      ? "text-danger-foreground"
      : tip.level === "warning"
        ? "text-warning-foreground"
        : "text-primary-text";
  return (
    <View className="mx-4 mb-2 rounded-xl border border-border bg-background px-3">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        className="flex-row items-center gap-2 py-2.5"
      >
        <Text className={`flex-1 font-sans text-sm font-medium ${color}`} numberOfLines={1}>
          {tip.title}
        </Text>
        <ThreadDisclosureChevron expanded={expanded} collapsedDirection="down" size={11} />
      </Pressable>
      {expanded ? (
        <ScrollView
          nestedScrollEnabled
          style={{ maxHeight: 144 }}
          keyboardShouldPersistTaps="handled"
        >
          <ThreadCardMarkdown
            {...threadRef}
            markdown={tip.body}
            workspaceRoot={workspaceRoot}
            setDirection={undefined}
            preserveSoftBreaks
          />
        </ScrollView>
      ) : null}
    </View>
  );
}

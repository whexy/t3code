import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadTip } from "@t3tools/contracts/orchestrationV2";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View, type ScrollViewInstance } from "react-native";
import Animated, { useAnimatedStyle, type DerivedValue } from "react-native-reanimated";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { ThreadDisclosureChevron } from "./thread-work-log";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { ThreadCardMarkdown } from "./PendingUserInputCard";

const tint: Record<ThreadTip["level"], string> = {
  note: "accent-primary-text",
  tip: "accent-primary-text",
  important: "accent-primary-text",
  warning: "accent-warning-foreground",
  caution: "accent-danger-foreground",
};

export function PinnedTip({
  threadRef,
  workspaceRoot,
  maxHeight,
}: {
  threadRef: ScopedThreadRef;
  workspaceRoot: string | null;
  /** The room above the keyboard and below the header. */
  maxHeight: DerivedValue<number>;
}) {
  const tip = useQuietThreadStructure(threadRef)?.projection.thread.tip;
  const [expanded, setExpanded] = useState(false);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: Math.min(320, maxHeight.value / 2) }));
  if (!tip) return null;
  const alerts = tip.level === "warning" || tip.level === "caution";
  return (
    <View className="mx-3 mb-1">
      <Animated.View
        style={expanded ? heightStyle : undefined}
        // The padding stays outside the scrolling part, so a cut-off line never touches the border.
        className={cn(
          "overflow-hidden rounded-[20px] border border-border bg-card",
          expanded && "py-3",
        )}
      >
        <ScrollView
          ref={scrollRef}
          nestedScrollEnabled
          scrollEnabled={expanded}
          alwaysBounceVertical={false}
          onContentSizeChange={() => {
            if (expanded) scrollRef.current?.flashScrollIndicators();
          }}
          style={{ flexGrow: 0, flexShrink: 1 }}
          keyboardShouldPersistTaps="handled"
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tip.title}
            accessibilityState={{ expanded }}
            onPress={() => {
              if (expanded) scrollRef.current?.scrollTo({ y: 0, animated: false });
              setExpanded(!expanded);
            }}
            className={cn(
              "flex-row items-start gap-2 px-4 active:opacity-70",
              expanded ? "pb-3" : "min-h-[44px] py-3 android:min-h-[48px]",
            )}
          >
            <SymbolView
              name={alerts ? "exclamationmark.triangle" : "pin"}
              size={14}
              tintColorClassName={tint[tip.level]}
              style={{ marginTop: 3 }}
            />
            <Text
              className="min-w-0 flex-1 text-sm font-t3-medium"
              numberOfLines={expanded ? undefined : 2}
            >
              {tip.title}
            </Text>
            <View className="mt-1">
              <ThreadDisclosureChevron expanded={expanded} collapsedDirection="down" size={11} />
            </View>
          </Pressable>
          {expanded ? (
            <View className="px-4 pb-1">
              <ThreadCardMarkdown
                {...threadRef}
                markdown={tip.body}
                workspaceRoot={workspaceRoot}
                setDirection={undefined}
                preserveSoftBreaks
              />
            </View>
          ) : null}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

import type { ScopedThreadRef, ThreadTip } from "@t3tools/contracts";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import { useState } from "react";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { MessageMarkdown } from "./MessageMarkdown.tsx";

export function PinnedTip({ tip, threadRef }: { tip: ThreadTip; threadRef: ScopedThreadRef }) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const color =
    tip.level === "caution"
      ? theme.danger
      : tip.level === "warning"
        ? theme.warningForeground
        : theme.primaryText;
  return (
    <View layout={{ gap: 4 }}>
      <Pressable
        onPress={() => setExpanded(!expanded)}
        layout={{ flexDirection: "row", alignItems: "center", padding: 10 }}
      >
        <Text fontSize={14} color={color} fontWeight="bold" numberOfLines={1} layout={{ flex: 1 }}>
          {tip.title}
        </Text>
        <Icon name={expanded ? "chevron.up" : "chevron.down"} size={11} color={theme.iconSubtle} />
      </Pressable>
      {expanded ? (
        <ScrollView
          contentInsetAdjustmentBehavior="never"
          isNestedScrollingEnabled
          layout={{ maxHeight: 144 }}
        >
          <ScrollViewContent>
            <MessageMarkdown threadRef={threadRef} text={tip.body} />
          </ScrollViewContent>
        </ScrollView>
      ) : null}
    </View>
  );
}

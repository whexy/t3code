import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadTip } from "@t3tools/contracts/orchestrationV2";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import { useState } from "react";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { MessageMarkdown } from "./MessageMarkdown.tsx";

export function PinnedTip({ tip, threadRef }: { tip: ThreadTip; threadRef: ScopedThreadRef }) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const alerts = tip.level === "warning" || tip.level === "caution";
  const color =
    tip.level === "caution"
      ? theme.danger
      : tip.level === "warning"
        ? theme.warningForeground
        : theme.primaryText;
  return (
    <View
      layout={{ borderWidth: 1, overflow: "hidden" }}
      style={{ background: theme.card, borderColor: theme.border, cornerRadius: 20 }}
    >
      <Pressable
        onPress={() => setExpanded(!expanded)}
        layout={{
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 8,
          minHeight: 44,
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 12,
          paddingBottom: 12,
        }}
      >
        <View layout={{ paddingTop: 2 }}>
          <Icon name={alerts ? "exclamationmark.triangle" : "pin"} size={14} color={color} />
        </View>
        <Text
          fontSize={14}
          color={theme.foreground}
          fontWeight="medium"
          numberOfLines={expanded ? 0 : 2}
          layout={{ flex: 1 }}
        >
          {tip.title}
        </Text>
        <View layout={{ paddingTop: 3 }}>
          <Icon
            name={expanded ? "chevron.up" : "chevron.down"}
            size={11}
            color={theme.iconSubtle}
          />
        </View>
      </Pressable>
      {expanded ? (
        <ScrollView
          contentInsetAdjustmentBehavior="never"
          isNestedScrollingEnabled
          layout={{ maxHeight: 240 }}
        >
          <ScrollViewContent layout={{ paddingLeft: 16, paddingRight: 16, paddingBottom: 16 }}>
            <MessageMarkdown threadRef={threadRef} text={tip.body} />
          </ScrollViewContent>
        </ScrollView>
      ) : null}
    </View>
  );
}

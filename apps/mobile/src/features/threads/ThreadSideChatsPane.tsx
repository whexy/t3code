import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { createSideChatRowsAtom } from "@t3tools/client-runtime/state/side-chat-rows";
import { useGT, useMessages } from "gt-react-native";
import { ScrollView, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { EmptyState } from "../../components/ui/EmptyState";
import { Menu } from "../../components/ui/Menu";
import { PaneListItem } from "../../components/ui/PaneListItem";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetPane } from "../../components/ui/SheetPane";
import { cn } from "../../lib/cn";
import { environmentThreadShells } from "../../state/threads";
import { useThreadListActions } from "../home/useThreadListActions";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-list";
import { STATUS_LABEL_BY_STATUS } from "./thread-list-items";

const sideChatRowsAtom = createSideChatRowsAtom(environmentThreadShells);

/** The thread's side chats, newest first, and where new ones start; a long press deletes one. */
export function ThreadSideChatsPane(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Null when a new side chat can start here. */
  readonly newSideChatUnavailableReason: string | null;
  readonly onNewSideChat: () => void;
  readonly onOpenSideChat: (threadId: ThreadId) => void;
}) {
  const ordered = useAtomValue(
    sideChatRowsAtom({ environmentId: props.environmentId, threadId: props.threadId }),
  );
  const { confirmDeleteThread } = useThreadListActions();
  const gt = useGT();
  const m = useMessages();
  const canStart = props.newSideChatUnavailableReason === null;
  const isEmpty = ordered.length === 0;
  return (
    <SheetPane>
      <AppBar
        title={gt`Side chats`}
        actions={
          isEmpty
            ? []
            : [
                {
                  accessibilityLabel: gt`New side chat`,
                  icon: "plus",
                  disabled: !canStart,
                  onPress: props.onNewSideChat,
                },
              ]
        }
      />
      <ScreenContent>
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName={isEmpty ? "pt-8 pb-6" : "px-3 pb-6"}
        >
          {isEmpty ? (
            <EmptyState
              variant="plain"
              title={gt`No side chats yet`}
              detail={
                props.newSideChatUnavailableReason ??
                gt`Ask a side question while this thread keeps working.`
              }
              {...(canStart
                ? { actionLabel: gt`New side chat`, onAction: props.onNewSideChat }
                : {})}
            />
          ) : (
            <>
              {canStart ? null : (
                <Text className="px-3 pt-3 text-xs text-foreground-muted">
                  {props.newSideChatUnavailableReason}
                </Text>
              )}
              {ordered.map((sideChat) => {
                const status = STATUS_LABEL_BY_STATUS[resolveThreadListStatus(sideChat)];
                return (
                  <Menu
                    key={sideChat.id}
                    shouldOpenOnLongPress
                    title={sideChat.title}
                    actions={[
                      {
                        id: "delete",
                        title: gt`Delete side chat`,
                        image: "trash",
                        attributes: { destructive: true },
                      },
                    ]}
                    onPressAction={({ nativeEvent }) => {
                      if (nativeEvent.event === "delete") confirmDeleteThread(sideChat);
                    }}
                  >
                    <PaneListItem
                      selected={false}
                      onPress={() => props.onOpenSideChat(sideChat.id)}
                    >
                      <View className="flex-row items-center gap-3">
                        <SymbolView
                          name={status?.icon ?? "bubble.left.and.bubble.right"}
                          size={16}
                          tintColorClassName={
                            status?.iconTintClassName ?? "accent-foreground-muted"
                          }
                          type="monochrome"
                        />
                        <View className="min-w-0 flex-1">
                          <Text textRole="body" className="text-foreground" numberOfLines={2}>
                            {sideChat.title}
                          </Text>
                          <Text
                            className={cn(
                              "mt-0.5 text-xs",
                              status?.className ?? "text-foreground-muted",
                            )}
                          >
                            {status?.label ? (
                              m(status.label)
                            ) : (
                              <RelativeTime timestamp={sideChat.updatedAt} />
                            )}
                          </Text>
                        </View>
                      </View>
                    </PaneListItem>
                  </Menu>
                );
              })}
            </>
          )}
        </ScrollView>
      </ScreenContent>
    </SheetPane>
  );
}

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { environmentThreadShells } from "../../state/threads";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { describeSideChatsAwaitingUser } from "./sideChatsStatus";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly hasSubagents?: boolean;
  readonly onOpenAgentsInspector?: () => void;
  /** Absent where this thread cannot have side chats. */
  readonly sideChats?: { readonly thread: ScopedThreadRef; readonly onOpen: () => void };
  readonly extraPanelItems?: ReadonlyArray<AppBarMenuItem>;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const agentsVisible = props.inspectorMode === "agents" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = [];
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  const sideChatsVisible = props.inspectorMode === "sideChats" && panes.auxiliaryPaneVisible;
  const sideChatsStatus = useSideChatsStatus(props.sideChats?.thread ?? null);
  const panelItems: AppBarMenuItem[] = [
    ...(props.hasSubagents && props.onOpenAgentsInspector
      ? [
          {
            id: "agents",
            title: gt`Agents`,
            icon: "person.2",
            selected: agentsVisible,
            onPress: agentsVisible ? toggleAuxiliaryPane : props.onOpenAgentsInspector,
          },
        ]
      : []),
    ...(props.hasThreadCwd
      ? [
          {
            id: "files",
            title: gt`Files`,
            icon: "folder",
            selected: filesVisible,
            disabled: !props.gitControls.canOpenFiles,
            onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
          },
        ]
      : []),
    ...(props.sideChats
      ? [
          {
            id: "side-chats",
            title: gt`Side chats`,
            icon: "bubble.left.and.bubble.right",
            ...(sideChatsStatus === null ? {} : { subtitle: sideChatsStatus }),
            selected: sideChatsVisible,
            onPress: sideChatsVisible ? toggleAuxiliaryPane : props.sideChats.onOpen,
          },
        ]
      : []),
    ...(props.extraPanelItems ?? []),
  ];
  // Panels open beside the thread, so they share one button instead of one each.
  const panelsMenu: AppBarMenu | null =
    panelItems.length === 0
      ? null
      : {
          title: gt`Panels`,
          icon: "sidebar.right",
          separateBackground: false,
          ...(sideChatsStatus === null ? {} : { status: sideChatsStatus }),
          items: panelItems,
        };
  // iOS lays out trailing items from the edge inward, so the first menu sits outermost.
  const menus = [panelsMenu, gitMenu, terminalMenu].filter(
    (menu): menu is AppBarMenu => menu !== null,
  );

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onBackToList={goBack}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
}

const NO_SIDE_CHATS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(
  Atom.withLabel("mobile-thread-header-side-chats:none"),
);

function useSideChatsStatus(ref: ScopedThreadRef | null): string | null {
  const sideChats = useAtomValue(
    ref === null ? NO_SIDE_CHATS_ATOM : environmentThreadShells.sideChatsAtom(ref),
  );
  return describeSideChatsAwaitingUser(sideChats);
}

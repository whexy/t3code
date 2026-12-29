import { useAtomValue } from "@effect/atom-react";
import { superThreadMapChangesSince } from "@t3tools/client-runtime/state/super-thread-map";
import {
  formatSuperThreadAlarmInterval,
  superThreadAlarmState,
  type SuperThreadAlarmState,
} from "@t3tools/client-runtime/state/super-threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  SuperThreadMap as SuperThreadMapState,
  SuperThreadMember,
} from "@t3tools/contracts/superThread";
import { isSuperThreadCoordinator, memberSuperThread } from "@t3tools/shared/superThreadAwareness";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { use, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetPane } from "../../components/ui/SheetPane";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useProjects, useQuietThreadShell } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { useWorkspacePaneState } from "../layout/AdaptiveWorkspaceLayout";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { SuperThreadMap } from "./SuperThreadMap";
import { SuperThreadMapFullScreen } from "./SuperThreadMapFullScreen";
import { MemberRow, SuperThreadNodeDetail } from "./SuperThreadNodeDetail";
import { useSuperThreadPanelLook } from "./superThreadPanelSeen";

/** The super thread's panel beside its conversation: goal, what changed, the map, the rest. */
export function SuperThreadPanel(props: {
  readonly threadRef: ScopedThreadRef;
  /** Whether this is the inspector's chosen pane; it is on screen while the pane is shown. */
  readonly active: boolean;
  readonly onOpenThread: (thread: SuperThreadMember) => void;
}) {
  const gt = useGT();
  const shell = useQuietThreadShell(props.threadRef);
  const { panes } = useWorkspacePaneState();
  // A sheet is mounted only while open; a column keeps its panes mounted while hidden.
  const inSheet = use(InspectorSheetContext) !== null;
  const seenAt = useSuperThreadPanelLook(
    shell == null || !isSuperThreadCoordinator(shell.source)
      ? null
      : scopedThreadKey(props.threadRef.environmentId, props.threadRef.threadId),
    props.active && (inSheet || panes.auxiliaryPaneVisible),
  );
  const detail = useQuietThreadStructure(props.threadRef);
  const [shownNodeId, setShownNodeId] = useState<string | null>(null);
  const [fullScreen, setFullScreen] = useState(false);
  const map = detail?.projection.thread.superThread?.map ?? null;
  const shownNode = map?.nodes.find((node) => node.id === shownNodeId) ?? null;
  const since = map === null ? null : superThreadMapChangesSince(map, seenAt);
  const alarm = shell === null ? null : superThreadAlarmState(shell);

  return (
    <SheetPane>
      <AppBar
        title={shownNode?.title ?? gt`Super thread`}
        subtitle={shownNode === null ? shell?.title : undefined}
        actions={
          shownNode === null && map !== null && map.nodes.length > 0
            ? [
                {
                  accessibilityLabel: gt`Open the map full screen`,
                  icon: "arrow.up.left.and.arrow.down.right",
                  onPress: () => setFullScreen(true),
                },
              ]
            : []
        }
      />
      <ScreenContent>
        <ScrollView
          className="flex-1"
          accessibilityElementsHidden={shownNode !== null}
          importantForAccessibility={shownNode === null ? "auto" : "no-hide-descendants"}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ gap: 20, padding: 16, paddingBottom: 32 }}
        >
          {shell !== null && !isSuperThreadCoordinator(shell.source) ? (
            <EmptyState
              variant="plain"
              title={gt`Not a super thread`}
              detail={gt`This thread has no task map.`}
            />
          ) : (
            <>
              <View className="gap-1.5 px-2">
                <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                  {gt({ context: "heading, what a super thread is working toward" })`Goal`}
                </Text>
                {map !== null && map.goal.trim().length > 0 ? (
                  <SuperThreadGoal goal={map.goal} />
                ) : (
                  <Text className="text-sm text-foreground-muted">
                    {detail === null
                      ? gt`Loading the plan…`
                      : gt`No goal yet. The agent writes it once it has a plan.`}
                  </Text>
                )}
              </View>
              {alarm !== null ? <SuperThreadAlarmCard alarm={alarm} /> : null}
              {since !== null && since.changes.length > 0 ? (
                <View className="gap-1 rounded-2xl bg-grouped-card p-4">
                  <Text className="text-sm font-t3-medium text-foreground">
                    {since.changes.length === 1
                      ? gt`The plan changed since you looked`
                      : gt`${plural(
                          { count: since.changes.length },
                          {
                            one: part`The plan changed ${{ count: since.changes.length }} time since you looked`,
                            other: part`The plan changed ${{ count: since.changes.length }} times since you looked`,
                          },
                        )}`}
                  </Text>
                  {since.changes.map((change) => (
                    <Text
                      key={change.revision}
                      selectable
                      className="text-sm text-foreground-muted"
                    >
                      {change.removed.length > 0
                        ? gt`${{ reason: change.reason }} · removed ${{ items: change.removed.map((node) => `"${node.title}"`).join(", ") }}`
                        : change.reason}
                    </Text>
                  ))}
                </View>
              ) : null}
              {map !== null && since !== null ? (
                <View className="gap-2">
                  <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
                    {gt`Task map`}
                  </Text>
                  <SuperThreadMap
                    map={map}
                    addedNodeIds={since.addedNodeIds}
                    onOpenThread={props.onOpenThread}
                    onShowNode={setShownNodeId}
                  />
                </View>
              ) : null}
              <SuperThreadMembers
                threadRef={props.threadRef}
                map={map}
                onOpen={props.onOpenThread}
              />
            </>
          )}
        </ScrollView>
        {/* Covers the map rather than replacing it, so the map keeps its zoom and scroll. */}
        {shownNode !== null && map !== null ? (
          <View className="absolute inset-0 bg-sheet-solid">
            <ScrollView
              className="flex-1"
              contentInsetAdjustmentBehavior="automatic"
              contentContainerStyle={{ gap: 16, padding: 16, paddingBottom: 32 }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Back to the map`}
                onPress={() => setShownNodeId(null)}
                className="min-h-11 flex-row items-center gap-1 self-start px-1"
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                <SymbolView name="chevron.left" size={14} tintColorClassName="accent-primary" />
                <Text className="text-base text-primary">{gt({
                  context: "noun, a super thread's task map",
                })`Map`}</Text>
              </Pressable>
              <SuperThreadNodeDetail node={shownNode} map={map} onOpenThread={props.onOpenThread} />
            </ScrollView>
          </View>
        ) : null}
        {map !== null ? (
          <SuperThreadMapFullScreen
            visible={fullScreen}
            title={shell?.title ?? gt`Super thread`}
            map={map}
            addedNodeIds={since?.addedNodeIds ?? new Set()}
            onClose={() => setFullScreen(false)}
            onOpenThread={props.onOpenThread}
          />
        ) : null}
      </ScreenContent>
    </SheetPane>
  );
}

/** The alarm the agent set to check on work that could stall without waking it. */
function SuperThreadAlarmCard(props: { readonly alarm: SuperThreadAlarmState }) {
  const gt = useGT();
  const m = useMessages();
  const { alarm } = props;
  return (
    <View className="gap-1 rounded-2xl bg-grouped-card p-4">
      <View className="flex-row items-center gap-2">
        <SymbolView name="timer" size={14} tintColorClassName="accent-foreground-muted" />
        <Text className="text-sm font-t3-medium text-foreground">
          {gt`Alarm every ${{ interval: formatSuperThreadAlarmInterval(alarm.everyMinutes, m) }}`}
        </Text>
      </View>
      <Text selectable className="text-sm text-foreground-muted">
        {alarm.reason}
      </Text>
      <Text className="text-xs text-foreground-muted">
        {alarm.nextRingAt === null
          ? gt`Counts down once this turn ends`
          : gt`Next check by ${{ time: new Date(alarm.nextRingAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) }}`}
      </Text>
    </View>
  );
}

const GOAL_LINES = 3;

/** Long goals fold to a few lines, like long messages in the conversation. */
function SuperThreadGoal(props: { readonly goal: string }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  return (
    <View className="items-start gap-1">
      {/* Measures the whole goal unclamped; a clamped Text reports only the lines it shows. */}
      <Text
        textRole="body"
        aria-hidden
        pointerEvents="none"
        className="absolute inset-x-0 top-0 opacity-0"
        onTextLayout={(event) => setClamped(event.nativeEvent.lines.length > GOAL_LINES)}
      >
        {props.goal}
      </Text>
      <Text
        selectable
        textRole="body"
        className="text-foreground"
        numberOfLines={expanded ? undefined : GOAL_LINES}
      >
        {props.goal}
      </Text>
      {clamped ? (
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => setExpanded(!expanded)}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <Text textRole="footnote" className="font-t3-medium text-primary">
            {expanded ? gt`Show less` : gt`Show full goal`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** The threads in the super thread's group that the map leaves out, settled ones included. */
function SuperThreadMembers(props: {
  readonly threadRef: ScopedThreadRef;
  readonly map: SuperThreadMapState | null;
  readonly onOpen: (member: SuperThreadMember) => void;
}) {
  const gt = useGT();
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const projects = useProjects();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const onMap = new Set(
    (props.map?.nodes ?? []).flatMap((node) =>
      (node.threads ?? []).map((thread) => scopedThreadKey(thread.environmentId, thread.threadId)),
    ),
  );
  const held = shells
    .filter(
      (shell) =>
        memberSuperThread(shell) === props.threadRef.threadId &&
        shell.deletedAt === null &&
        !onMap.has(scopedThreadKey(shell.environmentId, shell.id)),
    )
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  if (held.length === 0) {
    if (props.map !== null) return null;
    return (
      <ListSection title={gt`Threads`}>
        <Text className="p-4 text-sm text-foreground-muted">
          {gt`Threads the agent launches join its group and show up here.`}
        </Text>
      </ListSection>
    );
  }
  const projectTitleByKey = new Map(
    projects.map((project) => [scopedProjectKey(project.environmentId, project.id), project.title]),
  );
  return (
    <ListSection title={props.map === null ? gt`Threads` : gt`Not on the map`}>
      {held.map((shell, index) => (
        <MemberRow
          key={scopedThreadKey(shell.environmentId, shell.id)}
          shell={shell}
          hint={[
            projectTitleByKey.get(scopedProjectKey(shell.environmentId, shell.projectId)),
            savedConnectionsById[shell.environmentId]?.environmentLabel,
          ]
            .filter((part): part is string => !!part)
            .join(" · ")}
          first={index === 0}
          onOpen={props.onOpen}
        />
      ))}
    </ListSection>
  );
}

/* oxlint-disable t3code/no-untranslated-copy -- fork-only super thread UI, English until translated */
import { superThreadMapChangesSince } from "@t3tools/client-runtime/state/super-thread-map";
import {
  formatSuperThreadAlarmInterval,
  superThreadAlarmState,
  type SuperThreadAlarmState,
} from "@t3tools/client-runtime/state/super-threads";
import {
  type ScopedThreadRef,
  type SuperThreadMap as SuperThreadMapState,
  type SuperThreadMember,
  superThreadGroupId,
} from "@t3tools/contracts";
import { isSuperThreadCoordinator } from "@t3tools/shared/superThreadAwareness";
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
import { useProjects, useThreadShell, useThreadShells } from "../../state/entities";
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
  const shell = useThreadShell(props.threadRef);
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
        title={shownNode?.title ?? "Super thread"}
        subtitle={shownNode === null ? shell?.title : undefined}
        actions={
          shownNode === null && map !== null && map.nodes.length > 0
            ? [
                {
                  accessibilityLabel: "Open the map full screen",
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
              title="Not a super thread"
              detail="This thread has no task map."
            />
          ) : (
            <>
              <View className="gap-1.5 px-2">
                <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                  Goal
                </Text>
                {map !== null && map.goal.trim().length > 0 ? (
                  <SuperThreadGoal goal={map.goal} />
                ) : (
                  <Text className="text-sm text-foreground-muted">
                    {detail === null
                      ? "Loading the plan…"
                      : "No goal yet. The agent writes it once it has a plan."}
                  </Text>
                )}
              </View>
              {alarm !== null ? <SuperThreadAlarmCard alarm={alarm} /> : null}
              {since !== null && since.changes.length > 0 ? (
                <View className="gap-1 rounded-2xl bg-grouped-card p-4">
                  <Text className="text-sm font-t3-medium text-foreground">
                    {since.changes.length === 1
                      ? "The plan changed since you looked"
                      : `The plan changed ${since.changes.length} times since you looked`}
                  </Text>
                  {since.changes.map((change) => (
                    <Text
                      key={change.revision}
                      selectable
                      className="text-sm text-foreground-muted"
                    >
                      {change.reason}
                      {change.removed.length > 0
                        ? ` · removed ${change.removed.map((node) => `"${node.title}"`).join(", ")}`
                        : ""}
                    </Text>
                  ))}
                </View>
              ) : null}
              {map !== null && since !== null ? (
                <View className="gap-2">
                  <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
                    Task map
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
                accessibilityLabel="Back to the map"
                onPress={() => setShownNodeId(null)}
                className="min-h-11 flex-row items-center gap-1 self-start px-1"
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                <SymbolView name="chevron.left" size={14} tintColorClassName="accent-primary" />
                <Text className="text-base text-primary">Map</Text>
              </Pressable>
              <SuperThreadNodeDetail node={shownNode} map={map} onOpenThread={props.onOpenThread} />
            </ScrollView>
          </View>
        ) : null}
        {map !== null ? (
          <SuperThreadMapFullScreen
            visible={fullScreen}
            title={shell?.title ?? "Super thread"}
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
  const { alarm } = props;
  return (
    <View className="gap-1 rounded-2xl bg-grouped-card p-4">
      <View className="flex-row items-center gap-2">
        <SymbolView name="timer" size={14} tintColorClassName="accent-foreground-muted" />
        <Text className="text-sm font-t3-medium text-foreground">
          {`Alarm every ${formatSuperThreadAlarmInterval(alarm.everyMinutes)}`}
        </Text>
      </View>
      <Text selectable className="text-sm text-foreground-muted">
        {alarm.reason}
      </Text>
      <Text className="text-xs text-foreground-muted">
        {alarm.nextRingAt === null
          ? "Counts down once this turn ends"
          : `Next check by ${new Date(alarm.nextRingAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`}
      </Text>
    </View>
  );
}

const GOAL_LINES = 3;

/** Long goals fold to a few lines, like long messages in the conversation. */
function SuperThreadGoal(props: { readonly goal: string }) {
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
            {expanded ? "Show less" : "Show full goal"}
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
  const shells = useThreadShells();
  const projects = useProjects();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const groupId = superThreadGroupId(props.threadRef.threadId);
  const onMap = new Set(
    (props.map?.nodes ?? []).flatMap((node) =>
      (node.threads ?? []).map((thread) => scopedThreadKey(thread.environmentId, thread.threadId)),
    ),
  );
  const held = shells
    .filter(
      (shell) =>
        groupId !== undefined &&
        shell.group?.id === groupId &&
        shell.deletedAt === null &&
        shell.id !== props.threadRef.threadId &&
        !onMap.has(scopedThreadKey(shell.environmentId, shell.id)),
    )
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const title = props.map === null ? "Threads" : "Not on the map";
  if (held.length === 0) {
    if (title === "Not on the map") return null;
    return (
      <ListSection title="Threads">
        <Text className="p-4 text-sm text-foreground-muted">
          Threads the agent launches join its group and show up here.
        </Text>
      </ListSection>
    );
  }
  const projectTitleByKey = new Map(
    projects.map((project) => [scopedProjectKey(project.environmentId, project.id), project.title]),
  );
  return (
    <ListSection title={title}>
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

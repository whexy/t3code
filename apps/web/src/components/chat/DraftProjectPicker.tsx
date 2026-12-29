import type { DraftId } from "~/composerDraftStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { T, useGT } from "gt-react";
import { FolderIcon, FolderPlusIcon, NetworkIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useRef, useState } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useClientSettings } from "~/hooks/useSettings";
import { textDirection } from "~/textDirection";
import { moveDraftToProject } from "~/lib/moveDraftToProject";
import { readNewThreadProject } from "~/lib/newThreadProject";
import {
  pickableProjectGroups,
  resolveProjectDisplayTitle,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
} from "~/sidebarProjectGrouping";
import { useProjects } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { ProjectFavicon } from "../ProjectFavicon";
import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";
import { useSortedProjectGroups } from "../CommandPaletteLookups";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
  useComboboxFilter,
} from "../ui/combobox";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerContextLabel } from "../ComposerContextLabel";
import { ComposerControl } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import { DraftProjectName } from "./DraftProjectName";
import {
  openSuperThreadDraft,
  setSuperThreadDraft,
  useIsSuperThreadDraft,
} from "../superThread/superThreadDrafts";

const ADD_PROJECT_VALUE = "add-project";
const NO_PROJECT_VALUE = "no-project";
const SUPER_THREAD_VALUE = "super-thread";

interface PickerItem {
  readonly value: string;
  readonly label: string;
}

interface DraftProjectPickerProps {
  readonly draftId: DraftId | null;
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectTitle: string | null;
}

/** The new thread's project chip, leading the composer context strip. */
export function DraftProjectPicker({
  draftId,
  activeProjectRef,
  activeProjectTitle,
}: DraftProjectPickerProps) {
  const gt = useGT();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const openAddProject = () => openCommandPalette({ open: "add-project", draftId });
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const openProjectDraft = useNewThreadHandler();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const pickerFilter = useComboboxFilter();
  const highlightedPickerValueRef = useRef<string | null>(null);
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const composerFloatingLayerProps = useComposerMenuProps();
  const isSuperDraft = useIsSuperThreadDraft(draftId);

  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectGroups = useSortedProjectGroups(environmentLabelById);
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const environmentMachineById = new Map(
    environments.map(
      (environment) =>
        [
          environment.environmentId,
          resolveEnvironmentMachineKind(environment.serverConfig),
        ] as const,
    ),
  );
  const projectPickerEntries = buildSidebarProjectPickerEntries({
    groups: pickableProjectGroups(projectGroups),
    preferredProjectRef: activeProjectRef,
  });
  const projectEntryByKey = new Map(
    projectPickerEntries.map((entry) => [entry.group.projectKey, entry] as const),
  );
  const activeProjectGroup =
    activeProjectRef === null
      ? null
      : (projectGroups.find((group) =>
          group.memberProjectRefs.some(
            (projectRef) => scopedProjectKey(projectRef) === scopedProjectKey(activeProjectRef),
          ),
        ) ?? null);
  const activeProjectKey = activeProjectGroup?.projectKey ?? "";
  const canChooseProject = projectPickerEntries.length > 0;
  const menuEntries = projectPickerEntries.filter(
    ({ targetProject }) =>
      !isScratchProject(targetProject, scratchWorkspaceRootFor(targetProject.environmentId)),
  );
  const activeProject =
    activeProjectRef === null
      ? null
      : (projects.find(
          (project) =>
            project.environmentId === activeProjectRef.environmentId &&
            project.id === activeProjectRef.projectId,
        ) ?? null);
  const resolvedProjectTitle = activeProject
    ? resolveProjectDisplayTitle(activeProject, projects, projectGroupingSettings)
    : activeProjectTitle;
  const scratchTargetEnvironmentId = scratchEnvironmentId(activeProjectRef?.environmentId ?? null);
  const scratchWorkspaceRoot = scratchWorkspaceRootFor(scratchTargetEnvironmentId);
  const isScratchDraft =
    activeProject !== null &&
    isScratchProject(activeProject, scratchWorkspaceRootFor(activeProject.environmentId));

  // Pinning from a row keeps rows in place while the picker is open.
  const projectItems = useOrderWhileOpen(
    menuEntries.map(({ group }) => ({ value: group.projectKey, label: group.displayName })),
    (item) => item.value,
    pickerOpen,
  );
  // The footer rows stay last even when a project arrives while the picker is open.
  const pickerItems: readonly PickerItem[] = [
    ...projectItems,
    ...(scratchWorkspaceRoot === null
      ? []
      : [
          { value: NO_PROJECT_VALUE, label: gt`No project` },
          { value: SUPER_THREAD_VALUE, label: gt`Super thread` },
        ]),
    { value: ADD_PROJECT_VALUE, label: gt`Add project` },
  ];
  const pickerSearch = pickerQuery.trim();
  const filteredPickerItems =
    pickerSearch.length === 0
      ? pickerItems
      : pickerItems.filter(
          (item) =>
            item.value !== ADD_PROJECT_VALUE &&
            pickerFilter.contains(item, pickerSearch, (candidate) => candidate.label),
        );
  const selectedValue = isSuperDraft
    ? SUPER_THREAD_VALUE
    : isScratchDraft
      ? NO_PROJECT_VALUE
      : activeProjectKey;
  const selectedPickerItem = pickerItems.find((item) => item.value === selectedValue) ?? null;
  const noProjectShortcut = shortcutLabelForCommand(keybindings, "chat.newWithoutProject");

  // The picker can change the draft's target while the no-project home is
  // still being opened; a stale continuation must not retarget it again. Picking
  // a project clears the pending request, and the draft session is compared
  // against the store when the scratch project arrives.
  const pendingScratchRef = useRef<symbol | null>(null);
  const draftTargetKey = () => {
    const session = draftId ? useComposerDraftStore.getState().getDraftSession(draftId) : null;
    return session
      ? `${session.environmentId}:${session.projectId}:${session.logicalProjectKey}`
      : null;
  };
  const selectProject = async (project: (typeof projects)[number]) => {
    if (!draftId) {
      return;
    }
    pendingScratchRef.current = null;
    if (moveDraftToProject(draftId, project)) {
      return;
    }
    const projectRef = scopeProjectRef(project.environmentId, project.id);
    const group = useComposerDraftStore.getState().getDraftSession(draftId)?.group;
    await openProjectDraft(projectRef, group ? { group } : undefined);
  };
  const openScratchTarget = async (failureTitle?: string) => {
    if (scratchTargetEnvironmentId === null) {
      return null;
    }
    const request = Symbol("scratch");
    pendingScratchRef.current = request;
    const requestedTarget = draftTargetKey();
    const project = await openScratchProject(scratchTargetEnvironmentId, failureTitle);
    if (!project || pendingScratchRef.current !== request || draftTargetKey() !== requestedTarget) {
      return null;
    }
    pendingScratchRef.current = null;
    return project;
  };
  const startScratch = async () => {
    if (isScratchDraft) {
      return;
    }
    const project = await openScratchTarget();
    if (project) {
      await selectProject(project);
    }
  };

  const startSuperThread = async () => {
    if (draftId && isScratchDraft) {
      setSuperThreadDraft(draftId, true);
      return;
    }
    const project = await openScratchTarget(gt`Could not start a super thread`);
    if (!project) {
      return;
    }
    if (draftId && moveDraftToProject(draftId, project)) {
      setSuperThreadDraft(draftId, true);
      return;
    }
    await openSuperThreadDraft(
      scopeProjectRef(project.environmentId, project.id),
      openProjectDraft,
    );
  };

  const triggerName = isSuperDraft
    ? gt`Super thread`
    : isScratchDraft
      ? gt`No project`
      : (resolvedProjectTitle ?? gt`Choose a project`);
  const triggerIcon = isSuperDraft ? (
    <NetworkIcon className="size-3 shrink-0" aria-hidden="true" />
  ) : activeProjectGroup && !isScratchDraft ? (
    <ProjectFavicon project={activeProjectGroup} className="size-3 shrink-0" />
  ) : (
    <FolderIcon className="size-3 shrink-0" aria-hidden="true" />
  );

  if (!canChooseProject) {
    return (
      <ComposerControl
        size="xs"
        className="min-w-0 max-w-full"
        onClick={openAddProject}
        data-composer-context-control
      >
        <FolderPlusIcon className="size-3 shrink-0" aria-hidden="true" />
        <ComposerContextLabel>{resolvedProjectTitle ?? gt`Add a project`}</ComposerContextLabel>
      </ComposerControl>
    );
  }

  return (
    <Combobox
      items={pickerItems}
      filteredItems={filteredPickerItems}
      autoHighlight
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) => a.value === b.value}
      open={pickerOpen}
      onItemHighlighted={(item) => {
        highlightedPickerValueRef.current = item?.value ?? null;
      }}
      onOpenChange={(open) => {
        setPickerOpen(open);
        setPickerQuery("");
      }}
      value={selectedPickerItem}
      onValueChange={(item) => {
        if (!item) return;
        setPickerOpen(false);
        if (item.value === ADD_PROJECT_VALUE) {
          openAddProject();
          return;
        }
        if (item.value === SUPER_THREAD_VALUE) {
          void startSuperThread();
          return;
        }
        if (item.value === NO_PROJECT_VALUE) {
          if (isSuperDraft && draftId) {
            setSuperThreadDraft(draftId, false);
            return;
          }
          void startScratch();
          return;
        }
        const entry = projectEntryByKey.get(item.value);
        if (!entry || item.value === activeProjectKey) {
          return;
        }
        void selectProject(readNewThreadProject(entry.targetProject));
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <ComboboxTrigger
              render={<ComposerControl size="xs" />}
              // A combobox is named only by attributes, never by the project name inside it.
              aria-label={triggerName}
              data-draft-project-trigger=""
              data-composer-context-control
              className="min-w-0 max-w-full active:scale-100"
            />
          }
        >
          {triggerIcon}
          <ComposerContextLabel>{triggerName}</ComposerContextLabel>
        </TooltipTrigger>
        <TooltipPopup side="top" dir={textDirection(triggerName)}>
          {triggerName}
        </TooltipPopup>
      </Tooltip>
      <ComboboxPopup
        align="start"
        side="top"
        className="w-72 overflow-hidden"
        {...composerFloatingLayerProps}
      >
        <ComboboxSearchInput
          aria-label={gt`Search projects`}
          placeholder={gt`Search projects...`}
          value={pickerQuery}
          onChange={(event) => setPickerQuery(event.target.value)}
          onKeyDown={(event) => {
            const highlighted = highlightedPickerValueRef.current;
            const group = highlighted ? projectEntryByKey.get(highlighted)?.group : undefined;
            if (!group || !canPinProjectGroup(group) || !isProjectPinShortcut(event, keybindings)) {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            toggleProjectGroupPin(group);
          }}
        />
        <ComboboxEmpty>
          <T>No matching projects.</T>
        </ComboboxEmpty>
        <ComboboxList
          footerItems={filteredPickerItems.filter(
            (item) =>
              item.value === NO_PROJECT_VALUE ||
              item.value === SUPER_THREAD_VALUE ||
              item.value === ADD_PROJECT_VALUE,
          )}
        >
          {(item: PickerItem) => {
            const entry = projectEntryByKey.get(item.value);
            return (
              <ComboboxItem key={item.value} hideIndicator value={item}>
                {item.value === ADD_PROJECT_VALUE ? (
                  <FolderPlusIcon className="size-4 shrink-0" />
                ) : item.value === NO_PROJECT_VALUE ? (
                  <FolderIcon className="size-4 shrink-0" />
                ) : item.value === SUPER_THREAD_VALUE ? (
                  <NetworkIcon className="size-4 shrink-0" />
                ) : entry ? (
                  <ProjectFavicon project={entry.group} className="size-4 shrink-0" />
                ) : null}
                <Tooltip>
                  <TooltipTrigger render={<span className="min-w-0 flex-1 text-sm" />}>
                    <DraftProjectName value={item.label} />
                  </TooltipTrigger>
                  <TooltipPopup side="top">{item.label}</TooltipPopup>
                </Tooltip>
                {item.value === NO_PROJECT_VALUE && noProjectShortcut ? (
                  <span className="shrink-0 text-muted-foreground text-xs">
                    {noProjectShortcut}
                  </span>
                ) : null}
                {entry && canPinProjectGroup(entry.group) ? (
                  <ProjectPinButton
                    name={entry.group.displayName}
                    pinned={entry.group.pinned}
                    shortcutLabel={shortcutLabelForCommand(keybindings, "thread.pin")}
                    onToggle={() => toggleProjectGroupPin(entry.group)}
                  />
                ) : null}
                {entry && showProjectEnvironments ? (
                  <ProjectEnvironmentBadge
                    group={entry.group}
                    primaryEnvironmentId={primaryEnvironmentId}
                    machineByEnvironmentId={environmentMachineById}
                  />
                ) : null}
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

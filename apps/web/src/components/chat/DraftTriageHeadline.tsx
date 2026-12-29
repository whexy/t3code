import type { ComponentProps } from "react";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { isTriagePrompt } from "@t3tools/shared/triagePrompt";
import { useGT } from "gt-react";
import { ListTreeIcon } from "lucide-react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useProjects } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { DraftHeroHeadline } from "./DraftHeroHeadline";
import { SuperThreadDraftHeadline } from "../superThread/SuperThreadDraftHeadline";
import { useIsSuperThreadDraft } from "../superThread/superThreadDrafts";

/** Names the group the draft's thread joins; a machine with Thread groups off joins none. */
function DraftGroupNote({
  draftId,
  activeProjectRef,
}: Pick<ComponentProps<typeof DraftHeroHeadline>, "draftId" | "activeProjectRef">) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const name = useComposerDraftStore((store) =>
    draftId ? (store.getDraftSession(draftId)?.group?.name ?? null) : null,
  );
  const sendsToGroup =
    environments.find((entry) => entry.environmentId === activeProjectRef?.environmentId)
      ?.serverConfig?.settings.threadGroupsEnabled === true;
  if (name === null || !sendsToGroup) return null;
  return (
    <p className="mx-auto flex max-w-full items-center justify-center gap-1.5 text-muted-foreground text-sm">
      <ListTreeIcon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 truncate">{gt`In group ${{ name }}`}</span>
    </p>
  );
}

/** The project choice lives in the composer strip, so an ordinary draft keeps only its group. */
export function DraftTriageHeadline(props: ComponentProps<typeof DraftHeroHeadline>) {
  const { draftId, activeProjectRef } = props;
  const projects = useProjects();
  const isSuperDraft = useIsSuperThreadDraft(draftId);
  const { scratchWorkspaceRootFor } = useScratchProject();
  // A boolean, so typing in a draft does not re-render the hero.
  const isTriageDraftPrompt = useComposerDraftStore((store) =>
    draftId ? isTriagePrompt(store.getComposerDraft(draftId)?.prompt ?? "") : false,
  );
  const activeProject =
    activeProjectRef === null
      ? null
      : (projects.find(
          (project) =>
            project.environmentId === activeProjectRef.environmentId &&
            project.id === activeProjectRef.projectId,
        ) ?? null);
  const isTriageDraft =
    isTriageDraftPrompt &&
    activeProject !== null &&
    isScratchProject(activeProject, scratchWorkspaceRootFor(activeProject.environmentId));
  if (isSuperDraft && draftId) {
    return (
      <SuperThreadDraftHeadline
        draftId={draftId}
        environmentId={activeProjectRef?.environmentId ?? null}
      />
    );
  }
  return isTriageDraft ? (
    <DraftHeroHeadline {...props} />
  ) : (
    <DraftGroupNote draftId={draftId} activeProjectRef={activeProjectRef} />
  );
}

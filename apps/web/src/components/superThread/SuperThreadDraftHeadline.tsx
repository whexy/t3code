/* oxlint-disable t3code/no-untranslated-copy -- fork-only super thread UI, English until translated */
import type { EnvironmentId } from "@t3tools/contracts";

import type { DraftId } from "~/composerDraftStore";
import { useEnvironments } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { InlineButton } from "../ui/button";
import { setSuperThreadDraft } from "./superThreadDrafts";

/** The empty-draft hero for a super thread, so the person knows what sending will create. */
export function SuperThreadDraftHeadline(props: {
  readonly draftId: DraftId;
  readonly environmentId: EnvironmentId | null;
}) {
  const { environmentId } = props;
  const { environments } = useEnvironments();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: true,
  });
  // Its members are its thread group, so the machine it runs on needs Thread groups on.
  const groupsOff =
    environments.find((entry) => entry.environmentId === environmentId)?.serverConfig?.settings
      .threadGroupsEnabled === false;
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col items-center">
      <h1 className="w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
        New super thread
      </h1>
      <p className="mt-2 flex h-6 w-full items-center justify-center gap-1.5 text-sm text-muted-foreground">
        <span className="min-w-0 truncate">
          {groupsOff
            ? "Super threads need Thread groups on this machine."
            : "Describe the goal. It launches threads across your projects and maps the plan."}
        </span>
        <span aria-hidden>·</span>
        {groupsOff && environmentId !== null ? (
          <InlineButton
            tone="muted"
            className="pointer-events-auto shrink-0"
            onClick={() =>
              void updateSettings({
                environmentId,
                input: { patch: { threadGroupsEnabled: true } },
              })
            }
          >
            Turn on Thread groups
          </InlineButton>
        ) : (
          <InlineButton
            tone="muted"
            className="pointer-events-auto shrink-0"
            onClick={() => setSuperThreadDraft(props.draftId, false)}
          >
            Make it a normal thread
          </InlineButton>
        )}
      </p>
    </div>
  );
}

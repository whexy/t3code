import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import type { RefObject } from "react";
import { Platform, Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { NavigationRow } from "../../components/ui/NavigationRow";
import { cn } from "../../lib/cn";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { createNewTaskDraft, waitForComposerDraftsLoaded } from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { markSuperThreadDraft } from "./superThreadCreations";

/**
 * Opens a No project draft that becomes a super thread when sent, as web does. `option` is the
 * environment the No project row would use.
 */
export function NewSuperThreadRow(props: {
  readonly option: { readonly environmentId: EnvironmentId; readonly ready: boolean } | null;
  /** The request a tap started; the picker aborts it when the person leaves or picks another row. */
  readonly pendingRef: RefObject<AbortController | null>;
  readonly onStart: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });
  const selectDetail = useSelectWorkspaceDetail();
  const { option, pendingRef, onStart } = props;
  if (option === null) return null;
  const { environmentId, ready } = option;
  const title = gt`New super thread`;
  const subtitle = gt`Coordinate threads across projects`;

  const fail = (error: unknown) =>
    Dialog.alert(
      gt`Could not start a super thread`,
      thrownErrorMessage(error, m) ??
        gt`The folder for threads without a project could not be created.`,
    );
  const openDraft = async (signal: AbortSignal) => {
    const scratch = await openScratch({ environmentId, input: {} });
    if (signal.aborted) return;
    if (scratch._tag === "Failure") {
      if (!isAtomCommandInterrupted(scratch)) fail(squashAtomCommandFailure(scratch));
      return;
    }
    await waitForComposerDraftsLoaded();
    if (signal.aborted) return;
    const draftId = createNewTaskDraft({ environmentId, projectId: scratch.value.id });
    await markSuperThreadDraft(draftId);
    if (signal.aborted) return;
    selectDetail({
      name: "Thread",
      params: { draft: { environmentId, projectId: scratch.value.id, title, draftId } },
    });
  };
  const start = async () => {
    if (!ready || pendingRef.current) return;
    onStart();
    const request = new AbortController();
    pendingRef.current = request;
    await openDraft(request.signal).catch((error: unknown) => {
      if (!request.signal.aborted) fail(error);
    });
    if (pendingRef.current === request) pendingRef.current = null;
  };
  const icon = (size: number) => (
    <SymbolView
      name="point.3.connected.trianglepath.dotted"
      size={size}
      tintColorClassName="accent-icon-muted"
      type="monochrome"
    />
  );

  if (Platform.OS === "android") {
    return (
      <View collapsable={false} className="overflow-hidden rounded-[28px] bg-grouped-card">
        <NavigationRow
          className="bg-grouped-card"
          title={title}
          subtitle={subtitle}
          disabled={!ready}
          onPress={() => void start()}
          leading={icon(22)}
        />
      </View>
    );
  }
  return (
    <View collapsable={false} className="overflow-hidden rounded-[24px] bg-grouped-card">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityHint={subtitle}
        disabled={!ready}
        onPress={() => void start()}
        className={cn(
          "flex-row items-center gap-3 bg-grouped-card px-4 py-3.5",
          !ready && "opacity-45",
        )}
      >
        <View className="h-7 w-7 items-center justify-center">{icon(18)}</View>
        <View className="min-w-0 flex-1">
          <Text className="text-base font-t3-bold leading-snug">{title}</Text>
          <Text className="text-xs leading-snug text-foreground-muted" numberOfLines={1}>
            {subtitle}
          </Text>
        </View>
        <SymbolView
          name="chevron.right"
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      </Pressable>
    </View>
  );
}

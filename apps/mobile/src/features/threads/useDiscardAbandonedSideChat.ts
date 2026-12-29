import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useEffectEvent } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadOutboxManager } from "../../state/thread-outbox";
import { getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { freshSideChats } from "./freshSideChats";

/** Every screen that shows `ref` calls this; the last one to go away discards an unused side chat. */
export function useDiscardAbandonedSideChat(ref: ScopedThreadRef | null) {
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const discard = useEffectEvent((target: ScopedThreadRef) => {
    void deleteThread({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, onlyIfUnused: true },
    });
  });
  const environmentId = ref?.environmentId ?? null;
  const threadId = ref?.threadId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- deletes a server thread when the last screen showing it goes away
  useEffect(() => {
    if (environmentId === null || threadId === null) return;
    const key = scopedThreadKey(environmentId, threadId);
    freshSideChats.enter(key);
    return () => {
      freshSideChats.leave(key);
      // Waits a tick so a screen that replaces this one, such as maximizing it, enters first.
      setTimeout(() => {
        const outbox = appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom);
        const written = {
          draft: getComposerDraftSnapshot(key),
          queuedMessages: outbox[key] ?? [],
        };
        if (freshSideChats.takeAbandoned(key, written)) discard({ environmentId, threadId });
      }, 0);
    };
  }, [environmentId, threadId]);
}

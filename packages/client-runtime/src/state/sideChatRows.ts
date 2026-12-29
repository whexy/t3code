import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { parseThreadKey, threadKey } from "./entities.ts";
import { type createEnvironmentThreadShellAtoms, quietThreadShellList } from "./threadShell.ts";

/**
 * A parent's side chats, newest first, for a list that shows each one's status and time.
 * `sideChatsAtom` ignores both.
 */
export function createSideChatRowsAtom(
  threads: Pick<
    ReturnType<typeof createEnvironmentThreadShellAtoms>,
    "sideChatsAtom" | "threadShellAtom"
  >,
) {
  const family = Atom.family((key: string) => {
    const parent = parseThreadKey(key);
    const rows = quietThreadShellList(
      Atom.make((get) =>
        get(threads.sideChatsAtom(parent)).map(
          (sideChat) =>
            get(
              threads.threadShellAtom({
                environmentId: parent.environmentId,
                threadId: sideChat.id,
              }),
            ) ?? sideChat,
        ),
      ),
    );
    return Atom.make((get) =>
      [...get(rows)].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    ).pipe(Atom.withLabel(`environment-side-chat-rows:${key}`));
  });
  return (parent: ScopedThreadRef) => family(threadKey(parent));
}

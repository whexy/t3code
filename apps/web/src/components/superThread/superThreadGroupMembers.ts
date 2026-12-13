import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { memberSuperThread } from "@t3tools/shared/superThreadAwareness";
import * as Atom from "effect/reactivity/Atom";

import { environmentThreadShells } from "../../state/threads";

const NO_MEMBERS: ReadonlyArray<ScopedThreadRef> = [];

// Keyed by the member list, so a member's own updates leave the list and its rows alone.
const groupMembersAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous = NO_MEMBERS;
  let previousKeys = "";
  return Atom.make((get) => {
    const members = get(environmentThreadShells.quietThreadShellsAtom)
      .filter((shell) => memberSuperThread(shell) === ref.threadId && shell.deletedAt === null)
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((shell) => scopeThreadRef(shell.environmentId, shell.id));
    const keys = members.map(threadKey).join("\n");
    if (keys === previousKeys) return previous;
    previousKeys = keys;
    previous = members.length === 0 ? NO_MEMBERS : members;
    return previous;
  }).pipe(Atom.withLabel(`web-super-thread-group-members:${key}`));
});

/**
 * A super thread's members: the threads in its group on every environment this client holds,
 * oldest first, settled ones included.
 */
export function useSuperThreadGroupMembers(ref: ScopedThreadRef): ReadonlyArray<ScopedThreadRef> {
  return useAtomValue(groupMembersAtomFamily(threadKey(ref)));
}

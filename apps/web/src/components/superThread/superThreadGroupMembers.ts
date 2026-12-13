import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { type ScopedThreadRef, superThreadGroupId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentThreadShells } from "../../state/threads";

const NO_MEMBERS: ReadonlyArray<ScopedThreadRef> = [];

// Keyed by the member list, so a member's own updates leave the list and its rows alone.
const groupMembersAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  const groupId = superThreadGroupId(ref.threadId);
  let previous = NO_MEMBERS;
  let previousKeys = "";
  return Atom.make((get) => {
    if (groupId === undefined) return NO_MEMBERS;
    const members = get(environmentThreadShells.quietThreadShellsAtom)
      .filter(
        (shell) =>
          shell.group?.id === groupId &&
          shell.deletedAt === null &&
          !(shell.environmentId === ref.environmentId && shell.id === ref.threadId),
      )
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

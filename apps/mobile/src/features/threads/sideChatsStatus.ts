import { type M, mSource, msg, part, plural } from "gt-react-native";

import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-list";

/** Side chats waiting on the user, for a menu that hides them until it opens. */
export function describeSideChatsAwaitingUser(
  sideChats: ReadonlyArray<Parameters<typeof resolveThreadListStatus>[0]>,
  resolve: M = mSource,
): string | null {
  let approvals = 0;
  let inputs = 0;
  for (const sideChat of sideChats) {
    const status = resolveThreadListStatus(sideChat);
    if (status === "approval") approvals += 1;
    else if (status === "input") inputs += 1;
  }
  const parts = [
    approvals > 0
      ? resolve(
          msg`${plural(
            { count: approvals },
            {
              one: part`${{ count: approvals }} side chat needs approval`,
              other: part`${{ count: approvals }} side chats need approval`,
            },
          )}`,
        )
      : null,
    inputs > 0
      ? resolve(
          msg`${plural(
            { count: inputs },
            {
              one: part`${{ count: inputs }} side chat needs input`,
              other: part`${{ count: inputs }} side chats need input`,
            },
          )}`,
        )
      : null,
  ].filter((text) => text !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

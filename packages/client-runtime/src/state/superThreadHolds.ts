import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  isSuperThreadCoordinator,
  memberSuperThread,
  superThreadMembersHoldCompletion,
} from "@t3tools/shared/superThreadAwareness";

/**
 * How long the last known members of a disconnected environment still count. The connection
 * retries at least every 5 minutes, so an environment silent for longer is likely down, and its
 * member must not keep the super thread quiet for good.
 */
export const DISCONNECTED_MEMBERS_HOLD_MS = 10 * 60_000;

type Shells = ReadonlyArray<OrchestrationV2ThreadShell>;

/** What a notifier keeps for one environment whose super threads it announces. */
export interface SuperThreadNotifier {
  /** Each announced thread's last observation, with the hold it was judged by. */
  readonly previous: Map<
    ThreadId,
    { readonly raw: OrchestrationV2ThreadShell; readonly membersHold: boolean }
  >;
  readonly gate: { retain(keys: ReadonlySet<ThreadId>): void };
  /** Observes the live threads again; does nothing while the environment is not live. */
  readonly reobserve: () => void;
}

function membersBySuperThread(threads: Shells): ReadonlyMap<ThreadId, Shells> {
  const members = new Map<ThreadId, OrchestrationV2ThreadShell[]>();
  for (const thread of threads) {
    const superThreadId = memberSuperThread(thread);
    if (superThreadId === undefined) continue;
    const known = members.get(superThreadId);
    if (known === undefined) members.set(superThreadId, [thread]);
    else known.push(thread);
  }
  return members;
}

/**
 * Whether working members hold a super thread's completion, across every environment of
 * `notifiers`. A change on one environment observes the super threads it affects on the others.
 * An environment that was never live counts as idle.
 */
export function createSuperThreadHolds(notifiers: ReadonlyMap<EnvironmentId, SuperThreadNotifier>) {
  const environments = new Map<
    EnvironmentId,
    { readonly live: boolean; readonly members: ReadonlyMap<ThreadId, Shells> }
  >();
  let expiry: ReturnType<typeof setTimeout> | undefined;

  const holds = (thread: OrchestrationV2ThreadShell): boolean =>
    isSuperThreadCoordinator(thread) &&
    superThreadMembersHoldCompletion(
      [...environments.values()].flatMap(({ members }) => members.get(thread.id) ?? []),
    );

  const recheck = (changed: { readonly id: EnvironmentId; readonly first: boolean } | null) => {
    for (const [environmentId, notifier] of notifiers) {
      if (environmentId === changed?.id || !environments.get(environmentId)?.live) continue;
      let affected = false;
      let forgotten = false;
      for (const [threadId, state] of notifier.previous) {
        if (!isSuperThreadCoordinator(state.raw)) continue;
        const held = holds(state.raw);
        if (held === state.membersHold) continue;
        affected = true;
        // The completion was passed over before this environment's working member was known, so it
        // is seen anew: the member can still release it.
        if (held && changed?.first) forgotten = notifier.previous.delete(threadId);
      }
      if (forgotten) notifier.gate.retain(new Set(notifier.previous.keys()));
      if (affected) notifier.reobserve();
    }
  };

  // Restarts whenever a connection drops or returns: when all of them dropped together, they
  // also return one after another.
  const scheduleExpiry = () => {
    clearTimeout(expiry);
    if ([...environments.values()].every(({ live }) => live)) return;
    // oxlint-disable-next-line effecttsgo/global-timers -- The notifier runs outside an Effect runtime.
    expiry = setTimeout(() => {
      // Nothing live means this client is offline, which says nothing about the members.
      if (![...environments.values()].some(({ live }) => live)) return;
      for (const [id, { live }] of environments) if (!live) environments.delete(id);
      recheck(null);
    }, DISCONNECTED_MEMBERS_HOLD_MS);
  };

  return {
    holds,
    /** Takes an environment's live threads, before it observes them itself. */
    update(environmentId: EnvironmentId, threads: Shells): void {
      const known = environments.get(environmentId);
      environments.set(environmentId, { live: true, members: membersBySuperThread(threads) });
      if (!known?.live) scheduleExpiry();
      recheck({ id: environmentId, first: known === undefined });
    },
    disconnect(environmentId: EnvironmentId): void {
      const known = environments.get(environmentId);
      if (!known?.live) return;
      environments.set(environmentId, { ...known, live: false });
      scheduleExpiry();
    },
    remove(environmentId: EnvironmentId): void {
      if (!environments.delete(environmentId)) return;
      scheduleExpiry();
      recheck(null);
    },
  };
}

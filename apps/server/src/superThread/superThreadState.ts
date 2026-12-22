import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  SUPER_THREAD_MAP_MAX_CHANGES,
  SUPER_THREAD_MAP_MAX_EDGES,
  SUPER_THREAD_MAP_MAX_NODES,
  superThreadGroupId,
  type SuperThreadInternalCommand,
  type SuperThreadLaunchKey,
  type SuperThreadMap,
  type SuperThreadMapEdgeRef,
  type SuperThreadMapUpdate,
  type SuperThreadMember,
} from "@t3tools/contracts/superThread";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { isCoordinator } from "./superThreadGroup.ts";

export function handoffMessage(
  members: readonly { readonly threadId: ThreadId; readonly environmentId?: string }[],
  instruction?: string,
) {
  return [
    "Take over coordination of this group. Read each existing member with t3_thread_read before assigning work. Use the supplied environmentId for linked members. Treat transcripts as context and respect pending approvals.",
    JSON.stringify(members),
    "Build the task map from actual progress, linking existing threads. Account for any unfinished work in this conversation and delegate remaining implementation. Avoid duplicating work. Brief me on progress, blockers and decisions, then coordinate the next steps.",
    instruction?.trim(),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Followed runs beyond this drop the oldest, so an unreachable environment cannot grow the list. */
const SUPER_THREAD_MAX_FOLLOWING = 50;

export const isSameMember = (left: SuperThreadMember, right: SuperThreadMember) =>
  left.environmentId === right.environmentId && left.threadId === right.threadId;

/** The thread a super thread command leaves, or why it refuses. */
export function applySuperThreadCommand(
  thread: OrchestrationV2AppThread,
  command: Exclude<
    SuperThreadInternalCommand,
    { readonly type: "super_thread.member.wake" | "super_thread.alarm.ring" }
  >,
  now: DateTime.Utc,
): OrchestrationV2AppThread | { readonly refused: string } {
  const state = thread.superThread;
  if (state === undefined) return { refused: `Thread ${thread.id} is not a super thread.` };
  if (thread.deletedAt !== null) return { refused: `Thread ${thread.id} is deleted.` };
  switch (command.type) {
    case "super_thread.members.migrated":
      return { ...thread, superThread: { ...state, members: [] } };
    case "super_thread.member.follow": {
      const { run } = command;
      const following = state.following ?? [];
      if (following.some((entry) => isSameMember(entry, run) && entry.runId === run.runId)) {
        return thread;
      }
      return {
        ...thread,
        superThread: {
          ...state,
          following: [...following, run].slice(-SUPER_THREAD_MAX_FOLLOWING),
        },
      };
    }
    case "super_thread.launch.pending":
      return {
        ...thread,
        superThread: {
          ...state,
          pendingLaunches: [
            ...(withoutLaunch(state, command.launch).pendingLaunches ?? []),
            command.launch,
          ],
        },
      };
    case "super_thread.launch.end":
      return { ...thread, superThread: withoutLaunch(state, command.launch) };
    case "super_thread.map.update": {
      const map = applySuperThreadMapUpdate(state.map, command.update, DateTime.formatIso(now));
      return "refused" in map ? map : { ...thread, superThread: { ...state, map } };
    }
    case "super_thread.alarm.set": {
      const { alarm: _cleared, ...rest } = state;
      const { everyMinutes, reason } = command.alarm;
      return {
        ...thread,
        superThread:
          everyMinutes === null
            ? rest
            : { ...rest, alarm: { everyMinutes, reason, setAt: DateTime.formatIso(now) } },
      };
    }
  }
}

const sameLaunch = (a: SuperThreadLaunchKey, b: SuperThreadLaunchKey) =>
  a.environmentId === b.environmentId &&
  a.requestNamespace === b.requestNamespace &&
  a.clientRequestId === b.clientRequestId;

/** Leaves the key out rather than empty, so a super thread with nothing pending stores nothing. */
const withoutLaunch = (
  state: NonNullable<OrchestrationV2AppThread["superThread"]>,
  launch: SuperThreadLaunchKey,
): NonNullable<OrchestrationV2AppThread["superThread"]> => {
  const { pendingLaunches, ...rest } = state;
  const left = (pendingLaunches ?? []).filter((pending) => !sameLaunch(pending, launch));
  return left.length === 0 ? rest : { ...rest, pendingLaunches: left };
};

const edgeKey = (edge: SuperThreadMapEdgeRef) => JSON.stringify([edge.from, edge.to]);

/** Applies one agent patch: upserts keep their node's place, and removing a node removes its edges. */
export function applySuperThreadMapUpdate(
  current: SuperThreadMap | undefined,
  update: SuperThreadMapUpdate,
  at: string,
): SuperThreadMap | { readonly refused: string } {
  const base = update.reset === true ? undefined : current;
  const nodes = new Map((base?.nodes ?? []).map((node) => [node.id, node]));
  const removed: Array<{ id: string; title: string }> = [];
  for (const id of update.removeNodes ?? []) {
    const node = nodes.get(id);
    if (node === undefined) continue;
    nodes.delete(id);
    removed.push({ id, title: node.title });
  }
  const added: Array<string> = [];
  for (const node of update.upsertNodes ?? []) {
    if (!nodes.has(node.id)) added.push(node.id);
    nodes.set(node.id, node);
  }
  if (nodes.size > SUPER_THREAD_MAP_MAX_NODES) {
    return { refused: `A map holds at most ${SUPER_THREAD_MAP_MAX_NODES} nodes.` };
  }

  const edges = new Map((base?.edges ?? []).map((edge) => [edgeKey(edge), edge]));
  for (const edge of update.removeEdges ?? []) edges.delete(edgeKey(edge));
  for (const edge of update.upsertEdges ?? []) {
    if (edge.from === edge.to)
      return { refused: `Edge ${edge.from} → ${edge.to} links a node to itself.` };
    edges.set(edgeKey(edge), edge);
  }
  for (const edge of edges.values()) {
    const missing = [edge.from, edge.to].find((id) => !nodes.has(id));
    if (missing === undefined) continue;
    // An edge the patch names is a mistake; an older edge simply goes with its removed node.
    if ((update.upsertEdges ?? []).some((named) => edgeKey(named) === edgeKey(edge))) {
      return {
        refused: `Edge ${edge.from} → ${edge.to} names node "${missing}", which is not on the map.`,
      };
    }
    edges.delete(edgeKey(edge));
  }
  if (edges.size > SUPER_THREAD_MAP_MAX_EDGES) {
    return { refused: `A map holds at most ${SUPER_THREAD_MAP_MAX_EDGES} edges.` };
  }

  const revision = (current?.revision ?? 0) + 1;
  return {
    goal: update.goal ?? base?.goal ?? "",
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    revision,
    updatedAt: at,
    changes: [
      ...(base?.changes ?? []),
      {
        revision,
        reason: update.reason,
        at,
        added: added.filter((id) => nodes.has(id)),
        removed: removed.filter(({ id }) => !nodes.has(id)),
      },
    ].slice(-SUPER_THREAD_MAP_MAX_CHANGES),
  };
}

/**
 * `thread.tags-updated` replaces the thread record without counting as activity or alerting, and
 * every client already decodes it; a new event type would break clients older than this server.
 */
export const superThreadUpdatedEvent = (
  thread: OrchestrationV2AppThread,
  occurredAt: DateTime.Utc,
) => ({
  type: "thread.tags-updated" as const,
  threadId: thread.id,
  providerInstanceId: thread.providerInstanceId,
  occurredAt,
  payload: thread,
});

/**
 * The shell streams on every thread change, so it leaves the map to thread detail. `members` stays
 * empty for clients from before super threads used thread groups, which require it.
 */
export const superThreadShellFields = (
  thread: OrchestrationV2AppThread,
): Pick<OrchestrationV2ThreadShell, "superThread"> =>
  thread.superThread === undefined
    ? {}
    : {
        superThread: {
          members: [],
          ...(thread.superThread.alarm === undefined ? {} : { alarm: thread.superThread.alarm }),
        },
      };

/** What the notification relay reads to tell a super thread and its members apart. */
export const superThreadAwarenessFields = (
  thread: OrchestrationV2AppThread,
): Pick<OrchestrationV2ThreadShell, "superThread" | "group"> => ({
  ...superThreadShellFields(thread),
  ...(thread.group == null ? {} : { group: thread.group }),
});

/** Whether a thread's MCP session should see the super thread tools; a failed read hides them. */
export const isSuperThread = <E, R>(
  projectionStore: {
    readonly getThread: (threadId: ThreadId) => Effect.Effect<OrchestrationV2AppThread, E, R>;
  },
  threadId: ThreadId,
) =>
  projectionStore.getThread(threadId).pipe(
    Effect.map(isCoordinator),
    Effect.orElseSucceed(() => false),
  );

/**
 * Why `thread.create` refuses a super thread: its members are its thread group, so it needs
 * Thread groups on this machine and an id a group id can name.
 */
export const superThreadCreateRefusal = Effect.fnUntraced(function* <E, R>(
  command: { readonly threadId: ThreadId; readonly superThread?: true | undefined },
  readThreadGroupsEnabled: Effect.Effect<boolean, E, R>,
) {
  if (command.superThread !== true) return undefined;
  if (superThreadGroupId(command.threadId) === undefined) {
    return `A super thread needs an id of letters, digits, - and _, at most 58 long; ${command.threadId} is not one.`;
  }
  return (yield* readThreadGroupsEnabled)
    ? undefined
    : "Super threads need Thread groups. Turn it on in this machine's Settings → Labs, then try again.";
});

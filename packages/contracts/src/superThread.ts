import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** A thread in a super thread's group, possibly in a linked environment. */
export const SuperThreadMember = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type SuperThreadMember = typeof SuperThreadMember.Type;

const SUPER_THREAD_GROUP_PREFIX = "super-";

/**
 * A super thread's group id names the super thread, so any machine or client can tell a member
 * from its own row. Undefined for an id a group id cannot hold, which no super thread may have.
 */
export const superThreadGroupId = (superThreadId: string): string | undefined =>
  /^[a-zA-Z0-9_-]{1,58}$/.test(superThreadId)
    ? `${SUPER_THREAD_GROUP_PREFIX}${superThreadId}`
    : undefined;

/** The super thread whose group this is, or undefined for any other group. */
export const superThreadIdOfGroup = (groupId: string | undefined): ThreadId | undefined =>
  groupId?.startsWith(SUPER_THREAD_GROUP_PREFIX) === true &&
  groupId.length > SUPER_THREAD_GROUP_PREFIX.length
    ? ThreadId.make(groupId.slice(SUPER_THREAD_GROUP_PREFIX.length))
    : undefined;

/** One run of a member. */
export const SuperThreadMemberRun = Schema.Struct({
  ...SuperThreadMember.fields,
  runId: RunId,
});
export type SuperThreadMemberRun = typeof SuperThreadMemberRun.Type;

/** What a member's run did that wakes its super thread; `stopped` only ends a follow. */
export const SuperThreadMemberOutcome = Schema.Literals([
  "completed",
  "failed",
  "waiting",
  "stopped",
]);
export type SuperThreadMemberOutcome = typeof SuperThreadMemberOutcome.Type;

const MapNodeId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

/** What the agent says about a node; a linked thread's own state outranks it in clients. */
export const SuperThreadMapNodeStatus = Schema.Literals([
  "planned",
  "active",
  "blocked",
  "done",
  "dropped",
]);
export type SuperThreadMapNodeStatus = typeof SuperThreadMapNodeStatus.Type;

export const SuperThreadMapNode = Schema.Struct({
  id: MapNodeId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  /** Purpose, boundaries and what counts as done. */
  detail: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
  /** The current remark, such as why the node is blocked. */
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(300))),
  /** Nodes sharing a group are drawn in one lane. */
  group: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  status: SuperThreadMapNodeStatus,
  /** Members of this super thread doing the work. */
  threads: Schema.optional(Schema.Array(SuperThreadMember).check(Schema.isMaxLength(8))),
});
export type SuperThreadMapNode = typeof SuperThreadMapNode.Type;

/** `depends`: `to` waits for `from`, and sets the left-to-right order. `relates` only links. */
export const SuperThreadMapEdgeKind = Schema.Literals(["depends", "relates"]);
export type SuperThreadMapEdgeKind = typeof SuperThreadMapEdgeKind.Type;

export const SuperThreadMapEdgeRef = Schema.Struct({ from: MapNodeId, to: MapNodeId });
export type SuperThreadMapEdgeRef = typeof SuperThreadMapEdgeRef.Type;

export const SuperThreadMapEdge = Schema.Struct({
  ...SuperThreadMapEdgeRef.fields,
  kind: SuperThreadMapEdgeKind,
  label: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(60))),
});
export type SuperThreadMapEdge = typeof SuperThreadMapEdge.Type;

export const SUPER_THREAD_MAP_MAX_NODES = 100;
export const SUPER_THREAD_MAP_MAX_EDGES = 200;
export const SUPER_THREAD_MAP_MAX_CHANGES = 20;

/** One agent write, kept so clients can say what changed since a person last looked. */
export const SuperThreadMapChange = Schema.Struct({
  revision: Schema.Int,
  reason: Schema.String,
  /** A string like the thread's other nested times, since the stored thread JSON maps only its own. */
  at: IsoDateTime,
  added: Schema.Array(MapNodeId),
  removed: Schema.Array(Schema.Struct({ id: MapNodeId, title: Schema.String })),
});
export type SuperThreadMapChange = typeof SuperThreadMapChange.Type;

/** Written only by the super agent; read-only for people. */
export const SuperThreadMap = Schema.Struct({
  goal: Schema.String.check(Schema.isMaxLength(4000)),
  nodes: Schema.Array(SuperThreadMapNode).check(Schema.isMaxLength(SUPER_THREAD_MAP_MAX_NODES)),
  edges: Schema.Array(SuperThreadMapEdge).check(Schema.isMaxLength(SUPER_THREAD_MAP_MAX_EDGES)),
  revision: Schema.Int,
  updatedAt: IsoDateTime,
  changes: Schema.Array(SuperThreadMapChange),
});
export type SuperThreadMap = typeof SuperThreadMap.Type;

/** A patch from the super agent; ids not named keep their nodes and edges. */
export const SuperThreadMapUpdate = Schema.Struct({
  reason: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  goal: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
  reset: Schema.optional(Schema.Boolean),
  upsertNodes: Schema.optional(
    Schema.Array(SuperThreadMapNode).check(Schema.isMaxLength(SUPER_THREAD_MAP_MAX_NODES)),
  ),
  removeNodes: Schema.optional(Schema.Array(MapNodeId)),
  upsertEdges: Schema.optional(
    Schema.Array(SuperThreadMapEdge).check(Schema.isMaxLength(SUPER_THREAD_MAP_MAX_EDGES)),
  ),
  removeEdges: Schema.optional(Schema.Array(SuperThreadMapEdgeRef)),
});
export type SuperThreadMapUpdate = typeof SuperThreadMapUpdate.Type;

/** One launch request: the caller's request namespace scopes its key before it leaves for the link. */
export const SuperThreadLaunchKey = Schema.Struct({
  environmentId: EnvironmentId,
  requestNamespace: Schema.String,
  clientRequestId: Schema.String,
});
export type SuperThreadLaunchKey = typeof SuperThreadLaunchKey.Type;

/**
 * A launch forwarded to a linked environment, written down before it goes so a restart can replay
 * it. `input` is the `t3_thread_launch` arguments without `environmentId`.
 */
export const SuperThreadPendingLaunch = Schema.Struct({
  ...SuperThreadLaunchKey.fields,
  input: Schema.Record(Schema.String, Schema.Unknown),
});
export type SuperThreadPendingLaunch = typeof SuperThreadPendingLaunch.Type;

export const SUPER_THREAD_ALARM_MIN_MINUTES = 5;
export const SUPER_THREAD_ALARM_MAX_MINUTES = 24 * 60;

const AlarmMinutes = Schema.Int.check(
  Schema.isBetween({
    minimum: SUPER_THREAD_ALARM_MIN_MINUTES,
    maximum: SUPER_THREAD_ALARM_MAX_MINUTES,
  }),
);
const AlarmReason = TrimmedNonEmptyString.check(Schema.isMaxLength(300));

/** The super agent's request: set or replace its alarm, or clear it with `everyMinutes: null`. */
export const SuperThreadAlarmUpdate = Schema.Struct({
  everyMinutes: Schema.NullOr(AlarmMinutes),
  reason: AlarmReason,
});
export type SuperThreadAlarmUpdate = typeof SuperThreadAlarmUpdate.Type;

/**
 * Wakes the super thread once it has been idle for `everyMinutes`, for work that can stall without
 * any member's outcome ever waking it. `setAt` names this alarm, so a replaced one never rings.
 */
export const SuperThreadAlarm = Schema.Struct({
  everyMinutes: AlarmMinutes,
  reason: AlarmReason,
  setAt: IsoDateTime,
});
export type SuperThreadAlarm = typeof SuperThreadAlarm.Type;

/** Present only while this thread coordinates its group. Its members are its group's threads. */
export const SuperThreadState = Schema.Struct({
  /**
   * Members recorded before super threads used thread groups, which only their migration reads;
   * empty once migrated. Clients from before then require the key.
   */
  members: Schema.Array(SuperThreadMember).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Absent until the agent draws one. */
  map: Schema.optionalKey(SuperThreadMap),
  /** Absent while no forwarded launch awaits its answer. */
  pendingLaunches: Schema.optionalKey(Schema.Array(SuperThreadPendingLaunch)),
  /**
   * Runs it started or inherited on members in linked environments, followed until they end, so a restart
   * here still wakes it for them.
   */
  following: Schema.optionalKey(Schema.Array(SuperThreadMemberRun)),
  /** Absent while no alarm is set. */
  alarm: Schema.optionalKey(SuperThreadAlarm),
});
export type SuperThreadState = typeof SuperThreadState.Type;

/**
 * The shell streams on every thread change, so it carries only the small parts the thread list
 * shows; the map rides on thread detail.
 */
export const SuperThreadShellState = Schema.Struct({
  /** Always empty: clients from before super threads used thread groups require the key. */
  members: SuperThreadState.fields.members,
  alarm: SuperThreadState.fields.alarm,
});
export type SuperThreadShellState = typeof SuperThreadShellState.Type;

/** Server-only commands. Each refuses a thread that is not a super thread. */
export const SuperThreadInternalCommand = Schema.Union([
  /** Empties the members recorded before super threads used thread groups, once they joined it. */
  Schema.Struct({
    type: Schema.Literal("super_thread.members.migrated"),
    commandId: CommandId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("super_thread.launch.pending"),
    commandId: CommandId,
    threadId: ThreadId,
    launch: SuperThreadPendingLaunch,
  }),
  Schema.Struct({
    type: Schema.Literal("super_thread.launch.end"),
    commandId: CommandId,
    threadId: ThreadId,
    launch: SuperThreadLaunchKey,
  }),
  Schema.Struct({
    type: Schema.Literal("super_thread.map.update"),
    commandId: CommandId,
    threadId: ThreadId,
    update: SuperThreadMapUpdate,
  }),
  Schema.Struct({
    type: Schema.Literal("super_thread.member.follow"),
    commandId: CommandId,
    threadId: ThreadId,
    run: SuperThreadMemberRun,
  }),
  /**
   * A member's run outcome, which wakes the super thread unless it is settled or archived. The
   * command id names the outcome, so each wakes it once; outcomes that arrive while a wake is
   * still queued join that wake.
   */
  Schema.Struct({
    type: Schema.Literal("super_thread.member.wake"),
    commandId: CommandId,
    threadId: ThreadId,
    run: SuperThreadMemberRun,
    outcome: SuperThreadMemberOutcome,
    title: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("super_thread.alarm.set"),
    commandId: CommandId,
    threadId: ThreadId,
    alarm: SuperThreadAlarmUpdate,
  }),
  /**
   * The alarm set at `setAt` came due. It wakes the super thread only if that alarm is still set
   * and the thread is unsettled, unarchived and has been idle for the alarm's interval.
   */
  Schema.Struct({
    type: Schema.Literal("super_thread.alarm.ring"),
    commandId: CommandId,
    threadId: ThreadId,
    setAt: IsoDateTime,
  }),
]);
export type SuperThreadInternalCommand = typeof SuperThreadInternalCommand.Type;

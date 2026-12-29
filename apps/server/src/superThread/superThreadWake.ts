import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2Notification,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type {
  SuperThreadAlarm,
  SuperThreadInternalCommand,
  SuperThreadMemberOutcome,
  SuperThreadMemberRun,
} from "@t3tools/contracts/superThread";
import * as DateTime from "effect/DateTime";

import { SUPER_THREAD_ALARM_TOOL_NAME } from "./superThreadRole.ts";
import { isSameMember, superThreadUpdatedEvent } from "./superThreadState.ts";

type WakeCommand = Extract<
  SuperThreadInternalCommand,
  { readonly type: "super_thread.member.wake" }
>;
type AlarmRingCommand = Extract<
  SuperThreadInternalCommand,
  { readonly type: "super_thread.alarm.ring" }
>;
type WakingOutcome = Exclude<SuperThreadMemberOutcome, "resumed" | "stopped">;
type SuperThreadUpdatedEvent = ReturnType<typeof superThreadUpdatedEvent>;
type WakeEvent =
  | SuperThreadUpdatedEvent
  | Omit<Extract<OrchestrationV2DomainEvent, { readonly type: "message.updated" }>, "id">;
type WakeDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
type WakePlan<Event> =
  | { readonly refused: string }
  | { readonly events: ReadonlyArray<Event>; readonly dispatch: WakeDispatch | undefined };

const WAKE_COMMAND_PREFIX = "super-thread-wake";
const WAKE_MESSAGE_PREFIX = `message:${WAKE_COMMAND_PREFIX}:`;
const WAKE_HEADER = "Threads you launched changed state:";
const WAKE_FOOTER =
  "Read each with t3_thread_read, passing its environmentId, before you act on it. End your turn when nothing is left for you to do; the next change wakes you again.";

/**
 * Names one outcome of one member run, so a replayed report wakes the super thread once. A wait is
 * named by its request alone: every followed run of a linked thread reports the thread's request.
 */
export const memberWakeCommandId = (
  superThreadId: ThreadId,
  run: SuperThreadMemberRun,
  outcome: SuperThreadMemberOutcome,
  requestId?: string,
) =>
  CommandId.make(
    [
      WAKE_COMMAND_PREFIX,
      superThreadId,
      run.environmentId,
      run.threadId,
      ...(outcome === "waiting" ? [] : [run.runId]),
      outcome,
      ...(requestId === undefined ? [] : [requestId]),
    ].join(":"),
  );

export const isMemberWakeMessage = (messageId: string) => messageId.startsWith(WAKE_MESSAGE_PREFIX);

const OUTCOME_TEXT: Record<WakingOutcome, string> = {
  completed: "completed its run",
  failed: "failed",
  waiting: "is waiting for the user to answer an approval or a question",
};

// A later outcome rebuilds a queued wake from its "- " lines, so each entry must stay on one line.
const oneLine = (text: string) => text.trim().replace(/\s+/g, " ");

const wakeLine = (command: WakeCommand, outcome: WakingOutcome) => {
  const title = oneLine(command.title ?? "");
  const name = title ? `"${title}" ` : "";
  return `- ${name}(threadId ${command.run.threadId}, environmentId ${command.run.environmentId}) ${OUTCOME_TEXT[outcome]}.`;
};

const ALARM_LINE_PREFIX = "- Your alarm rang:";
const ALARM_FOOTER = `Check that the work you are watching still moves, with t3_thread_read passing its environmentId, and act on anything stuck. Clear the alarm with ${SUPER_THREAD_ALARM_TOOL_NAME} once nothing left can stall without waking you; otherwise end your turn and it rings again.`;
const isAlarmLine = (line: string) => line.startsWith(ALARM_LINE_PREFIX);

const alarmLine = (alarm: SuperThreadAlarm) =>
  `${ALARM_LINE_PREFIX} nothing woke you for ${alarm.everyMinutes} minutes. You set it to watch: ${oneLine(alarm.reason)}`;

const wakeText = (lines: ReadonlyArray<string>) =>
  (lines.every(isAlarmLine) ? [...lines, ALARM_FOOTER] : [WAKE_HEADER, ...lines, WAKE_FOOTER]).join(
    "\n",
  );

const ALARM_NOTIFICATION: OrchestrationV2Notification = {
  source: { kind: "system" },
  outcome: "updated",
  summary: "Alarm: checking on watched work",
};

const wakeNotification = (
  lines: ReadonlyArray<string>,
  command: WakeCommand,
  outcome: WakingOutcome,
): OrchestrationV2Notification => {
  const memberLines = lines.filter((line) => !isAlarmLine(line)).length;
  if (memberLines > 1) {
    return {
      source: { kind: "system" },
      outcome: "updated",
      summary: `${memberLines} launched threads changed state`,
    };
  }
  const name = command.title?.trim() || command.run.threadId;
  return {
    source: { kind: "system" },
    outcome: outcome === "waiting" ? "updated" : outcome,
    summary: outcome === "waiting" ? `${name} is waiting for you` : `${name} ${outcome}`,
  };
};

/** Runs after the current turn. `isMemberWakeMessage` finds a queued wake by its message id. */
const wakeDispatch = (
  command: WakeCommand | AlarmRingCommand,
  line: string,
  notification: OrchestrationV2Notification,
): WakeDispatch => ({
  type: "message.dispatch",
  commandId: command.commandId,
  threadId: command.threadId,
  messageId: MessageId.make(`message:${command.commandId}`),
  text: wakeText([line]),
  notification,
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
  createdBy: "agent",
  creationSource: "server",
});

/**
 * What one member outcome does to its super thread: nothing on a settled or archived one, a line
 * added to a wake still queued, or a new queued wake. Runs under the super thread's command lock,
 * so a settle commits either before (no wake) or after (it cancels a queued wake, or refuses a
 * super thread the wake set running).
 */
export function planMemberWake(
  input: {
    readonly thread: OrchestrationV2AppThread;
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
    readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  },
  command: WakeCommand,
  now: DateTime.Utc,
): WakePlan<WakeEvent> {
  const { thread } = input;
  const state = thread.superThread;
  if (state === undefined) return { refused: `Thread ${thread.id} is not a super thread.` };
  if (thread.deletedAt !== null) return { refused: `Thread ${thread.id} is deleted.` };
  const followed = state.following ?? [];
  const outcome = command.outcome;
  const isRun = (entry: SuperThreadMemberRun) =>
    isSameMember(entry, command.run) && entry.runId === command.run.runId;
  // A run that waits, or goes on after waiting, has not ended: it stays followed.
  const following = followed.flatMap((entry) => {
    if (!isRun(entry)) return [entry];
    if (outcome === "waiting") return [{ ...entry, waiting: true as const }];
    const { waiting: _waiting, ...run } = entry;
    return outcome === "resumed" ? [run] : [];
  });
  const next = followed.some(isRun) ? { ...thread, superThread: { ...state, following } } : thread;
  const events: Array<WakeEvent> = next === thread ? [] : [superThreadUpdatedEvent(next, now)];
  if (
    outcome === "resumed" ||
    outcome === "stopped" ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.settledAt !== null
  ) {
    // A command must commit an event; the thread record stands in when nothing else changed.
    return { events: [superThreadUpdatedEvent(next, now)], dispatch: undefined };
  }
  const line = wakeLine(command, outcome);
  const queued = input.runs.find(
    (run) => run.status === "queued" && isMemberWakeMessage(run.userMessageId),
  );
  const message =
    queued === undefined
      ? undefined
      : input.messages.find((candidate) => candidate.id === queued.userMessageId);
  if (queued !== undefined && message !== undefined) {
    const lines = [...message.text.split("\n").filter((text) => text.startsWith("- ")), line];
    events.push({
      type: "message.updated",
      threadId: thread.id,
      runId: queued.id,
      ...(queued.rootNodeId === null ? {} : { nodeId: queued.rootNodeId }),
      providerInstanceId: queued.providerInstanceId,
      occurredAt: now,
      payload: {
        ...message,
        text: wakeText(lines),
        notification: wakeNotification(lines, command, outcome),
        updatedAt: now,
      },
    });
    return { events, dispatch: undefined };
  }
  return {
    events,
    dispatch: wakeDispatch(command, line, wakeNotification([line], command, outcome)),
  };
}

const FINISHED_RUN = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);

/**
 * When the alarm next rings: its interval after it was set or the super thread's last run ended,
 * whichever is later, so any turn, from a member's wake or the person, restarts the count.
 * `busy` while a run is unfinished, queued ones included: that turn restarts the count anyway.
 */
export function alarmDueAt(
  alarm: SuperThreadAlarm,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "status" | "completedAt">>,
): DateTime.Utc | "busy" {
  if (runs.some((run) => !FINISHED_RUN.has(run.status))) return "busy";
  const setAt = DateTime.makeUnsafe(alarm.setAt);
  const lastEnd = runs.reduce<DateTime.Utc>(
    (latest, run) =>
      run.completedAt !== null && DateTime.isGreaterThan(run.completedAt, latest)
        ? run.completedAt
        : latest,
    setAt,
  );
  return DateTime.add(lastEnd, { minutes: alarm.everyMinutes });
}

/**
 * Names one try to ring. A try that failed or rang nothing uses its id up, so the next one needs
 * its own; `planAlarmRing` keeps a second try from ringing twice.
 */
export const alarmRingCommandId = (superThreadId: ThreadId, triedAt: DateTime.Utc) =>
  CommandId.make(
    [WAKE_COMMAND_PREFIX, superThreadId, "alarm", DateTime.toEpochMillis(triedAt)].join(":"),
  );

/**
 * Whether a due alarm wakes its super thread. Decided under the command lock like a member's wake,
 * so it never wakes a settled or archived super thread, nor one a replaced alarm or a newer turn
 * has made not yet due.
 */
export function planAlarmRing(
  input: {
    readonly thread: OrchestrationV2AppThread;
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
  },
  command: AlarmRingCommand,
  now: DateTime.Utc,
): WakePlan<SuperThreadUpdatedEvent> {
  const { thread } = input;
  const state = thread.superThread;
  if (state === undefined) return { refused: `Thread ${thread.id} is not a super thread.` };
  if (thread.deletedAt !== null) return { refused: `Thread ${thread.id} is deleted.` };
  const alarm = state.alarm;
  const dueAt = alarm === undefined ? undefined : alarmDueAt(alarm, input.runs);
  if (
    alarm === undefined ||
    alarm.setAt !== command.setAt ||
    dueAt === undefined ||
    dueAt === "busy" ||
    DateTime.isGreaterThan(dueAt, now) ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.settledAt !== null
  ) {
    // A command must commit an event; the thread record stands in when nothing else changed.
    return { events: [superThreadUpdatedEvent(thread, now)], dispatch: undefined };
  }
  return { events: [], dispatch: wakeDispatch(command, alarmLine(alarm), ALARM_NOTIFICATION) };
}

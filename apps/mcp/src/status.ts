import type { RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadRunSummary, ThreadRuntimeSummary } from "@t3tools/client-runtime/state/models";
import {
  deriveLatestThreadRun,
  deriveThreadRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  derivePendingThreadRequests,
  fullAccessOverrideExplanation,
} from "@t3tools/client-runtime/state/thread-requests";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const MAX_MESSAGE_CHARS = 4_000;
/** One read_session_message page: the rest of a typical long reply in one or two calls. */
const READ_CHUNK_CHARS = 12_000;
const MAX_ACTIVITY_CHARS = 240;
const MAX_CHANGED_FILES = 20;

export const SessionState = Schema.Literals([
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
  "idle",
]);
export type SessionState = typeof SessionState.Type;

export const SessionUpdate = Schema.Struct({
  at: Schema.String,
  type: Schema.Literals(["user_message", "assistant_message", "system_message", "activity"]),
  text: Schema.String,
  streaming: Schema.optional(Schema.Literal(true)),
  truncated: Schema.optional(Schema.Literal(true)),
  /** A cut message: read the rest with read_session_message from `next_offset`. */
  item_id: Schema.optional(Schema.String),
  length: Schema.optional(Schema.Int),
  next_offset: Schema.optional(Schema.Int),
});
export type SessionUpdate = typeof SessionUpdate.Type;

const iso = DateTime.formatIso;

const cut = (text: string, max: number) =>
  text.length > max ? { text: `${text.slice(0, max)}…`, truncated: true as const } : { text };

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const TERMINAL_ITEM_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);

/** A finished tool call, labelled the way the old activity feed named it. */
function toolText(item: OrchestrationV2TurnItem): string | null {
  const outcome =
    item.toolNonExecutionKind === "declined"
      ? " declined"
      : item.status === "completed"
        ? ""
        : ` ${item.status}`;
  switch (item.type) {
    case "command_execution":
      return `Command run${outcome}: ${oneLine(item.input)}`;
    case "file_change":
      return `File change${outcome}: ${item.fileName}`;
    case "dynamic_tool":
      return `${item.toolName ?? "Tool call"}${outcome}${item.title ? `: ${oneLine(item.title)}` : ""}`;
    case "web_search":
      return `Web search${outcome}${item.patterns?.length ? `: ${item.patterns.join(", ")}` : ""}`;
    case "file_search":
      return `File search${outcome}${item.pattern ? `: ${item.pattern}` : ""}`;
    case "subagent":
      return `Subagent ${item.status}: ${oneLine(item.title ?? item.prompt)}`;
    default:
      return null;
  }
}

/** The text of a turn item that status reports as a message. */
function messageOf(item: OrchestrationV2TurnItem) {
  switch (item.type) {
    case "user_message":
      return { type: "user_message" as const, text: item.text };
    case "assistant_message":
      return {
        type: "assistant_message" as const,
        text: item.text,
        ...(item.streaming ? { streaming: true as const } : {}),
      };
    case "system_notice":
      return { type: "system_message" as const, text: item.message };
    default:
      return null;
  }
}

/** A message as an update, cut to MAX_MESSAGE_CHARS with what read_session_message needs for the rest. */
function messageUpdate(item: OrchestrationV2TurnItem): SessionUpdate | null {
  const message = messageOf(item);
  if (message === null) return null;
  const { text, ...rest } = message;
  return {
    // A streaming message grows in place; its updatedAt moves it past the cursor again.
    at: iso(item.updatedAt),
    ...rest,
    ...(text.length > MAX_MESSAGE_CHARS
      ? {
          text: `${text.slice(0, MAX_MESSAGE_CHARS)}…`,
          truncated: true as const,
          item_id: item.id,
          length: text.length,
          next_offset: MAX_MESSAGE_CHARS,
        }
      : { text }),
  };
}

/** Messages and the timeline entries worth narrating; tool starts and reasoning are noise. */
function itemUpdate(item: OrchestrationV2TurnItem): SessionUpdate | null {
  const message = messageUpdate(item);
  if (message !== null) return message;
  switch (item.type) {
    case "approval_request":
      return {
        at: iso(item.startedAt ?? item.updatedAt),
        type: "activity",
        ...cut(
          `Approval requested: ${oneLine(item.prompt ?? item.requestKind)}`,
          MAX_ACTIVITY_CHARS,
        ),
      };
    case "user_input_request":
      return {
        at: iso(item.startedAt ?? item.updatedAt),
        type: "activity",
        ...cut(
          `Question: ${item.questions.map((question) => oneLine(question.question)).join(" ")}`,
          MAX_ACTIVITY_CHARS,
        ),
      };
    case "error":
      return {
        at: iso(item.updatedAt),
        type: "activity",
        ...cut(`Error: ${oneLine(item.failure.message)}`, MAX_ACTIVITY_CHARS),
      };
    default: {
      if (!TERMINAL_ITEM_STATUSES.has(item.status)) return null;
      const text = toolText(item);
      return text === null
        ? null
        : {
            at: iso(item.completedAt ?? item.updatedAt),
            type: "activity",
            ...cut(text, MAX_ACTIVITY_CHARS),
          };
    }
  }
}

function collectUpdates(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  update: (item: OrchestrationV2TurnItem) => SessionUpdate | null = itemUpdate,
) {
  return rows
    .flatMap((row) => {
      // Rows a fork inherits belong to the session it came from.
      if (row.visibility !== "local") return [];
      const result = update(row.item);
      return result === null ? [] : [result];
    })
    .toSorted((left, right) => Date.parse(left.at) - Date.parse(right.at));
}

/** The user's and the agent's messages in a stretch of history, oldest first. */
export const historyMessages = (rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) =>
  collectUpdates(rows, messageUpdate);

/** What the sidebar reads to place a thread. Shells carry it; full projections derive it. */
export interface StateSignals {
  readonly runtime: Pick<ThreadRuntimeSummary, "status"> | null;
  readonly latestRun: Pick<ThreadRunSummary, "status"> | null;
  /** An approval or a question is open. */
  readonly waiting: boolean;
}

/** A raised hand first, then the run doing the work, then how the last run ended. */
export function sessionState(signals: StateSignals): SessionState {
  if (signals.waiting) return "waiting";
  const runtimeStatus = signals.runtime?.status ?? "idle";
  // Idle runtime with a run means background work holds it; report how that run ended.
  const status = runtimeStatus === "idle" ? (signals.latestRun?.status ?? "idle") : runtimeStatus;
  switch (status) {
    case "preparing":
    case "starting":
      return "starting";
    // Held by a request the user does not answer, such as a client tool call; T3 Code shows it as Working.
    case "waiting":
      return "running";
    case "cancelled":
      return "interrupted";
    case "rolled_back":
      return "idle";
    default:
      return status;
  }
}

/** A projection's state. Its runtime requests hold the open requests the shell would flag. */
export function threadState(projection: OrchestrationV2ThreadProjection): SessionState {
  const pending = derivePendingThreadRequests(projection);
  return sessionState({
    runtime: deriveThreadRuntime(projection),
    latestRun: deriveLatestThreadRun(projection),
    waiting: pending.approvals.length > 0 || pending.userInputs.length > 0,
  });
}

function waitingFor(projection: OrchestrationV2ThreadProjection) {
  const pending = derivePendingThreadRequests(projection);
  return {
    approvals: pending.approvals.map((approval) => ({
      request_id: approval.requestId,
      kind: approval.requestKind,
      ...(approval.appName === undefined ? {} : { app_name: approval.appName }),
      ...(approval.options === undefined ? {} : { options: approval.options }),
      ...(approval.detail === undefined ? {} : { detail: approval.detail }),
      ...(approval.reason === undefined ? {} : { reason: approval.reason }),
      ...(approval.fullAccessOverride === undefined
        ? {}
        : { full_access_note: fullAccessOverrideExplanation(approval.fullAccessOverride) }),
    })),
    questions: pending.userInputs.flatMap((input) =>
      input.questions.map((question) => ({
        request_id: input.requestId,
        question_id: question.id,
        header: question.header,
        multi_select: question.multiSelect,
        allow_custom_answer: question.allowCustomAnswer !== false,
        choices: question.options.map((option) => ({
          ...option,
          value: option.value ?? option.label,
        })),
        question: question.question,
      })),
    ),
  };
}

export const turnTimes = (
  latestRun: Pick<ThreadRunSummary, "requestedAt" | "startedAt" | "completedAt"> | null,
) => {
  const startedAt = latestRun?.startedAt ?? latestRun?.requestedAt ?? null;
  return latestRun === null || startedAt === null
    ? null
    : { started_at: startedAt, completed_at: latestRun.completedAt };
};

/** A cursor past everything the projection holds now, so the next status reports only what follows. */
export const latestCursor = (projection: OrchestrationV2ThreadProjection) =>
  collectUpdates(projection.visibleTurnItems).at(-1)?.at ?? iso(projection.updatedAt);

function changedFiles(projection: OrchestrationV2ThreadProjection, runId: RunId | undefined) {
  // The root run's checkpoint; subagent checkpoints nest under it and do not count.
  const checkpoint = projection.checkpoints.findLast(
    (candidate) =>
      candidate.runId === runId && candidate.appRunOrdinal !== null && candidate.status === "ready",
  );
  if (checkpoint === undefined || checkpoint.files.length === 0) return undefined;
  return {
    count: checkpoint.files.length,
    additions: checkpoint.files.reduce((sum, file) => sum + file.additions, 0),
    deletions: checkpoint.files.reduce((sum, file) => sum + file.deletions, 0),
    files: checkpoint.files
      .slice(0, MAX_CHANGED_FILES)
      .map(({ path, additions, deletions }) => ({ path, additions, deletions })),
  };
}

/**
 * Summarizes a thread for "how is it going?". Updates newer than `cursor`
 * come back oldest first, bounded to the latest `limit`; the returned cursor
 * makes the next call report only what changed since this one.
 */
export function summarizeSession(
  projection: OrchestrationV2ThreadProjection,
  options: { readonly cursor?: string | undefined; readonly limit: number },
) {
  const runtime = deriveThreadRuntime(projection);
  const latestRun = deriveLatestThreadRun(projection);
  const state = threadState(projection);
  const error = state === "failed" ? (runtime?.lastError ?? undefined) : undefined;
  const since = options.cursor === undefined ? Number.NaN : Date.parse(options.cursor);
  const fresh = collectUpdates(projection.visibleTurnItems).filter(
    (update) => Number.isNaN(since) || Date.parse(update.at) > since,
  );
  const updates = fresh.slice(-options.limit);
  const files = changedFiles(projection, latestRun?.runId);
  return {
    state,
    ...(error === undefined ? {} : { error }),
    ...(state === "waiting" ? { waiting_for: waitingFor(projection) } : {}),
    turn: turnTimes(latestRun),
    ...(files === undefined ? {} : { changed_files: files }),
    updates,
    omitted_updates: fresh.length - updates.length,
    cursor: fresh.at(-1)?.at ?? options.cursor ?? iso(projection.updatedAt),
  };
}

/**
 * One page of a message cut short, from `offset`, found among `rows`: the
 * recent window for status ids, or the history page the message came from.
 */
export function readMessage(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  itemId: string,
  offset: number,
) {
  const row = rows.find(
    (candidate) => candidate.visibility === "local" && candidate.item.id === itemId,
  );
  const message = row === undefined ? null : messageOf(row.item);
  if (message === null) {
    return Result.fail(
      `Message ${itemId} is not in this stretch of the session. Pass the history_cursor of the read_session_history page it came from, or call get_session_status for current updates.`,
    );
  }
  const { text, ...rest } = message;
  if (offset > text.length) {
    return Result.fail(`offset ${offset} is past the message's end; its length is ${text.length}.`);
  }
  const end = Math.min(offset + READ_CHUNK_CHARS, text.length);
  return Result.succeed({
    item_id: itemId,
    ...rest,
    text: text.slice(offset, end),
    offset,
    length: text.length,
    next_offset: end < text.length ? end : null,
  });
}

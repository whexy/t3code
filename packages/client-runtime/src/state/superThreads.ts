import { superThreadGroupId, superThreadIdOfGroup } from "@t3tools/contracts/superThread";
import * as DateTime from "effect/DateTime";
import { mSource, msg, type M } from "gt-i18n";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import { type EnvironmentThreadShell, threadRuntimeIsActive } from "./models.ts";

export interface CoordinatorAction {
  readonly id: "promote" | "demote";
  /** The server refuses a role change until the thread is idle. */
  readonly disabled: boolean;
}

export function coordinatorAction(thread: EnvironmentThreadShell): CoordinatorAction | undefined {
  if (!thread.group) return undefined;
  const disabled = threadRuntimeIsActive(thread.runtime) || thread.source.activeRunId != null;
  const coordinator = superThreadIdOfGroup(thread.group.id);
  if (thread.source.superThread)
    return coordinator === thread.id ? { id: "demote", disabled } : undefined;
  return coordinator === undefined && superThreadGroupId(thread.id)
    ? { id: "promote", disabled }
    : undefined;
}

type SuperThreadMemberStateInput = Pick<
  EnvironmentThreadShell,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "pendingBackgroundTasks"
  | "runtime"
>;

export function superThreadMemberNeedsInput(shell: SuperThreadMemberStateInput): boolean {
  return (
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    shell.pendingSubagentRequest != null ||
    (shell.pendingGuestMessageCount ?? 0) > 0
  );
}

/** A thread holding on work it awaits parks its runtime at idle; the sidebar shows it as Waiting. */
export function superThreadMemberIsWorking(shell: SuperThreadMemberStateInput): boolean {
  return (
    threadRuntimeIsActive(shell.runtime) ||
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks)
  );
}

export interface SuperThreadAlarmState {
  readonly everyMinutes: number;
  readonly reason: string;
  /** Null while a turn runs: the count restarts when it ends. */
  readonly nextRingAt: string | null;
}

/**
 * A super thread's alarm as the server times it: it rings its interval after it was set or the
 * last turn ended, whichever is later. Null when none is set or settling or archiving silenced it.
 */
export function superThreadAlarmState(
  shell: Pick<
    EnvironmentThreadShell,
    "source" | "latestRun" | "archivedAt" | "settledOverride" | "settledAt"
  >,
): SuperThreadAlarmState | null {
  const alarm = shell.source.superThread?.alarm;
  if (alarm === undefined) return null;
  if (
    shell.archivedAt !== null ||
    shell.settledOverride === "settled" ||
    shell.settledAt !== null
  ) {
    return null;
  }
  const { everyMinutes, reason } = alarm;
  const run = shell.latestRun;
  if (run !== null && run.completedAt === null) return { everyMinutes, reason, nextRingAt: null };
  const setAt = DateTime.makeUnsafe(alarm.setAt);
  const endedAt = run?.completedAt ? DateTime.makeUnsafe(run.completedAt) : setAt;
  const from = DateTime.max(setAt, endedAt);
  return {
    everyMinutes,
    reason,
    nextRingAt: DateTime.formatIso(DateTime.add(from, { minutes: everyMinutes })),
  };
}

/** An alarm's interval as the thread list shows it: "45m", "3h", "1h 30m". */
export function formatSuperThreadAlarmInterval(minutes: number, resolve: M = mSource): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return resolve(msg({ context: "duration" })`${{ minutes: rest }}m`);
  return rest === 0
    ? resolve(msg({ context: "duration" })`${{ hours }}h`)
    : resolve(msg({ context: "duration" })`${{ hours }}h ${{ minutes: rest }}m`);
}

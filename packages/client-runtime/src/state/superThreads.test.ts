import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { presentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { superThreadAlarmState } from "./superThreads.ts";

const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-06-20T00:${String(minute).padStart(2, "0")}:00.000Z`);

const superShell = (overrides = {}) => {
  const threadId = ThreadId.make("super");
  return presentThreadShell(EnvironmentId.make("env-local"), {
    ...v2ThreadShell,
    id: threadId,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    superThread: { members: [] },
    ...overrides,
  });
};

const done = (minute: number) =>
  ({
    latestRunId: RunId.make(`run-${minute}`),
    status: "completed",
    latestRunCompletedAt: at(minute),
  }) as const;

describe("superThreadAlarmState", () => {
  const alarm = { everyMinutes: 30, reason: "CI on #12", setAt: "2026-06-20T00:10:00.000Z" };
  const withAlarm = (overrides = {}) =>
    superShell({ superThread: { members: [], alarm }, ...overrides });

  it("counts from the later of setting it and the last turn ending, and waits out a running turn", () => {
    expect(superThreadAlarmState(withAlarm(done(5)))?.nextRingAt).toBe("2026-06-20T00:40:00.000Z");
    expect(superThreadAlarmState(withAlarm(done(20)))?.nextRingAt).toBe("2026-06-20T00:50:00.000Z");
    expect(
      superThreadAlarmState(
        withAlarm({
          latestRunId: RunId.make("run-w"),
          status: "running",
          activeRunId: RunId.make("run-w"),
        }),
      )?.nextRingAt,
    ).toBeNull();
  });

  it("is silent without an alarm or once settled", () => {
    expect(superThreadAlarmState(superShell())).toBeNull();
    expect(
      superThreadAlarmState(
        withAlarm({
          settledOverride: "settled",
          settledAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
        }),
      ),
    ).toBeNull();
  });
});

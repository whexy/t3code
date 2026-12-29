import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { presentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { createChangeCoordinator } from "./superThreadRole.ts";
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

describe("createChangeCoordinator", () => {
  const name = "Release";
  /** Groups by thread id, changed by the commands as each machine's server would. */
  const fleet = (groups: Record<string, { id: string; name: string }>, coordinator: string) => {
    const offline = new Set<string>();
    let uuids = 0;
    const command = <I extends { environmentId: EnvironmentId }>(apply: (input: I) => void) => ({
      label: "test",
      run: (_registry: AtomRegistry.AtomRegistry, input: I) =>
        offline.has(input.environmentId)
          ? Effect.fail("offline" as const)
          : Effect.sync(() => apply(input)),
    });
    const threads = () =>
      Object.entries(groups).map(([id, group]) =>
        presentThreadShell(EnvironmentId.make(id === coordinator ? "home" : `env-${id}`), {
          ...v2ThreadShell,
          id: ThreadId.make(id),
          group,
        }),
      );
    const change = createChangeCoordinator<void, "offline", void, "offline">({
      setGroup: command(({ input }) => {
        groups[input.threadId] = input.group!;
      }),
      coordinateGroup: command(({ input }) => {
        const id = input.action.type === "demote" ? input.action.groupId : `super-${coordinator}`;
        groups[coordinator] = { ...input.expectedGroup, id };
      }),
    });
    const run = (action: "promote" | "demote") =>
      Effect.exit(
        change.run(AtomRegistry.make(), {
          action,
          threads: threads(),
          group: groups[coordinator]!,
          target: threads().find((thread) => thread.id === coordinator)!,
          uuid: () => `uuid-${++uuids}`,
        }),
      );
    return { groups, offline, run };
  };

  it.effect("brings the group back together when a demotion that failed partway is retried", () =>
    Effect.gen(function* () {
      const group = { id: "super-lead", name };
      const h = fleet({ a: group, b: group, lead: group }, "lead");
      h.offline.add("env-b");
      expect(Exit.isFailure(yield* h.run("demote"))).toBe(true);
      expect(h.groups.lead).toEqual(group);
      h.offline.clear();
      expect(Exit.isSuccess(yield* h.run("demote"))).toBe(true);
      expect(new Set(Object.values(h.groups).map(({ id }) => id)).size).toBe(1);
    }),
  );

  it.effect("does not demote into the group an earlier demotion left behind", () =>
    Effect.gen(function* () {
      const h = fleet(
        {
          old: { id: "lead", name: "Old task" },
          a: { id: "super-lead", name },
          lead: { id: "super-lead", name },
        },
        "lead",
      );
      yield* h.run("demote");
      expect(h.groups.a!.id).toBe(h.groups.lead!.id);
      expect(h.groups.lead!.id).not.toBe(h.groups.old!.id);
    }),
  );

  it.effect(
    "appoints the coordinator and moves the other threads when one machine is offline",
    () =>
      Effect.gen(function* () {
        const group = { id: "group", name };
        const h = fleet({ a: group, b: group, lead: group }, "lead");
        h.offline.add("env-a");
        const result = yield* h.run("promote");
        expect(Exit.isSuccess(result) && result.value.unmoved).toHaveLength(1);
        expect(h.groups).toMatchObject({
          a: group,
          b: { id: "super-lead" },
          lead: { id: "super-lead" },
        });
      }),
  );
});

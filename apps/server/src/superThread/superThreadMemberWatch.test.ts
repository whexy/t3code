/* oxlint-disable t3code/no-mock-soup-in-tests -- the real orchestrator runs in memory; only the peer link and environment identity, which reach outside the process, are stubbed */
import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as SuperThreadMemberWatch from "./superThreadMemberWatch.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const here = EnvironmentId.make("environment:here");
const box = EnvironmentId.make("environment:box");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process in these tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

/** What the linked environment answers when the watch waits on a member's run there. */
const remoteRun = Deferred.makeUnsafe<"completed" | "failed">();

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "super-thread-member-watch" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false, threadGroupsEnabled: true },
  ),
);
const layerWatch = SuperThreadMemberWatch.layer.pipe(
  Layer.provideMerge(layerTest),
  Layer.provide(
    Layer.mock(ServerEnvironment.ServerEnvironment)({ getEnvironmentId: Effect.succeed(here) }),
  ),
  Layer.provide(
    Layer.mock(PeerForwarding.PeerForwarding)({
      waitForThread: (_scope, _environmentId, input) =>
        Deferred.await(remoteRun).pipe(
          Effect.map((status) => ({
            threadId: input.threadId,
            runId: input.runId ?? null,
            status,
            timedOut: false,
          })),
        ),
    }),
  ),
);

const setup = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const watch = yield* SuperThreadMemberWatch.SuperThreadMemberWatch;
  const eventSink = yield* EventSink.EventSinkV2;
  /** Creates a thread; `memberOf` launches it into that super thread's group. */
  const create = (threadId: ThreadId, superThread = false, memberOf?: ThreadId) =>
    orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:super"),
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      ...(superThread
        ? { superThread: true, group: { id: `super-${threadId}`, name: threadId } }
        : {}),
      ...(memberOf === undefined ? {} : { group: { id: `super-${memberOf}`, name: memberOf } }),
    });
  const send = (threadId: ThreadId, key: string) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${key}`),
      threadId,
      messageId: MessageId.make(`message:${key}`),
      text: key,
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
  /** Runs every event a command committed through the watch, as its event stream would. */
  const observe = (result: Effect.Success<ReturnType<typeof orchestrator.dispatch>>) =>
    Effect.forEach(result.storedEvents, ({ event }) => watch.handle(event), { discard: true });
  /** Commits a run update and hands it to the watch. */
  const finish = Effect.fn("test.finish")(function* (
    run: OrchestrationV2Run,
    status: "completed" | "failed",
  ) {
    const now = yield* DateTime.now;
    const event = {
      id: EventId.make(`event:${run.id}:${status}`),
      type: "run.updated",
      threadId: run.threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status, completedAt: now },
    } satisfies OrchestrationV2DomainEvent;
    yield* eventSink.write({ events: [event] });
    yield* watch.handle(event);
    return event;
  });
  const ask = Effect.fn("test.ask")(function* (
    run: OrchestrationV2Run,
    kind: "user_input" | "dynamic_tool_call",
  ) {
    const now = yield* DateTime.now;
    const event = {
      id: EventId.make(`event:${run.id}:${kind}`),
      type: "runtime-request.updated",
      threadId: run.threadId,
      runId: run.id,
      occurredAt: now,
      payload: {
        id: RuntimeRequestId.make(`request:${run.id}:${kind}`),
        nodeId: run.rootNodeId!,
        providerTurnId: null,
        nativeRequestRef: null,
        kind,
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: null,
      },
    } satisfies OrchestrationV2DomainEvent;
    yield* eventSink.write({ events: [event] });
    yield* watch.handle(event);
  });
  const runOf = (threadId: ThreadId) =>
    projections
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.map(({ runs }) => runs.toSorted((a, b) => b.ordinal - a.ordinal)[0]!));
  const wakesOf = (threadId: ThreadId) =>
    projections.getThreadProjection(threadId).pipe(
      Effect.map(({ messages, runs }) =>
        messages
          .filter((message) => message.id.startsWith("message:super-thread-wake:"))
          .map((message) => ({
            message,
            run: runs.find((run) => run.userMessageId === message.id)!,
          })),
      ),
    );
  return {
    orchestrator,
    projections,
    watch,
    create,
    send,
    observe,
    finish,
    ask,
    runOf,
    wakesOf,
  };
});

it.effect(
  "a group hands running work to an idle member, demotes it and hires a new coordinator",
  () =>
    Effect.gen(function* () {
      const t = yield* setup;
      const lead = ThreadId.make("planner");
      const worker = ThreadId.make("worker");
      const group = { id: "release", name: "Release" };
      for (const threadId of [lead, worker]) {
        yield* t.create(threadId);
        yield* t.orchestrator.dispatch({
          type: "thread.group.set",
          threadId,
          commandId: CommandId.make("group-" + threadId),
          group,
        });
        yield* t.send(threadId, threadId);
      }
      const promote = {
        type: "thread.group.coordinate",
        expectedGroup: group,
        threadId: lead,
        action: { type: "promote" },
      } as const;
      yield* t.orchestrator
        .dispatch({ ...promote, commandId: CommandId.make("busy") })
        .pipe(Effect.flip);
      yield* t.finish(yield* t.runOf(lead), "completed");
      yield* t.orchestrator.dispatch({ ...promote, commandId: CommandId.make("promote") });
      const promoted = yield* t.projections.getThreadProjection(lead);
      assert.isDefined(promoted.thread.superThread);
      assert.deepEqual(promoted.thread.group, { ...group, id: "super-planner" });
      assert.equal(promoted.messages[0]?.text, lead);
      assert.include(promoted.messages[1]!.text, worker);
      yield* t.orchestrator
        .dispatch({ ...promote, threadId: worker, commandId: CommandId.make("stale") })
        .pipe(Effect.flip);
      yield* t.finish(yield* t.runOf(lead), "completed");
      yield* t.finish(yield* t.runOf(worker), "completed");
      assert.lengthOf(yield* t.wakesOf(lead), 1);
      yield* t.finish(yield* t.runOf(lead), "completed");
      yield* t.orchestrator.dispatch({
        ...promote,
        expectedGroup: promoted.thread.group!,
        commandId: CommandId.make("demote"),
        action: { type: "demote", groupId: group.id },
      });
      assert.isUndefined((yield* t.projections.getThread(lead)).superThread);
      assert.deepEqual((yield* t.projections.getThread(worker)).group, group);
      const next = ThreadId.make("replacement");
      yield* t.orchestrator.dispatch({
        ...promote,
        threadId: next,
        commandId: CommandId.make("hire"),
        linkedMembers: [
          {
            environmentId: box,
            threadId: ThreadId.make("linked"),
            runId: RunId.make("linked-run"),
          },
        ],
        action: { type: "create", templateId: lead, instruction: "Prioritize the release." },
      });
      const hired = yield* t.projections.getThreadProjection(next);
      assert.equal(hired.thread.superThread?.following?.[0]?.runId, "linked-run");
      assert.include(hired.messages[0]!.text, box);
      assert.include(hired.messages[0]!.text, "Prioritize the release.");
      assert.deepEqual((yield* t.projections.getThread(lead)).group, {
        ...group,
        id: "super-replacement",
      });
    }).pipe(Effect.provide(layerWatch)),
);

it.effect(
  "a member's outcome wakes its super thread once, and outcomes behind a busy one join one wake",
  () =>
    Effect.gen(function* () {
      const t = yield* setup;
      const superThreadId = ThreadId.make("thread-super");
      const lead = ThreadId.make("thread-lead");
      const second = ThreadId.make("thread-second");
      const outsider = ThreadId.make("thread-not-a-member");
      yield* t.create(superThreadId, true);
      yield* t.send(superThreadId, "super:goal");
      const ownRun = yield* t.runOf(superThreadId);
      for (const threadId of [lead, second, outsider]) {
        yield* t.create(threadId, false, threadId === outsider ? undefined : superThreadId);
        yield* t.send(threadId, `${threadId}:task`);
      }

      // Busy with its own run, it queues the wake; the same outcome again adds nothing.
      const completed = yield* t.finish(yield* t.runOf(lead), "completed");
      yield* t.watch.handle(completed);
      // Neither a thread outside its group nor a tool call T3 answers itself wakes it.
      yield* t.finish(yield* t.runOf(outsider), "completed");
      const secondRun = yield* t.runOf(second);
      yield* t.ask(secondRun, "dynamic_tool_call");
      // Later outcomes join the wake that is still queued.
      yield* t.ask(secondRun, "user_input");
      yield* t.finish(secondRun, "failed");
      const [wake, ...others] = yield* t.wakesOf(superThreadId);
      assert.deepEqual(others, []);
      assert.equal(wake!.run.status, "queued");
      assert.deepEqual(
        wake!.message.text.split("\n").filter((line) => line.startsWith("- ")),
        [
          `- "${lead}" (threadId ${lead}, environmentId ${here}) completed its run.`,
          `- "${second}" (threadId ${second}, environmentId ${here}) is waiting for the user to answer an approval or a question.`,
          `- "${second}" (threadId ${second}, environmentId ${here}) failed.`,
        ],
      );
      assert.deepEqual(wake!.message.notification, {
        source: { kind: "system" },
        outcome: "updated",
        summary: "3 launched threads changed state",
      });

      // Its own run ending wakes nothing more.
      yield* t.finish(ownRun, "completed");
      assert.equal((yield* t.wakesOf(superThreadId)).length, 1);
    }).pipe(Effect.provide(layerWatch)),
);

it.effect("a settled super thread is not woken and stays settled", () =>
  Effect.gen(function* () {
    const t = yield* setup;
    const superThreadId = ThreadId.make("thread-settled-super");
    const member = ThreadId.make("thread-settled-member");
    yield* t.create(superThreadId, true);
    yield* t.create(member, false, superThreadId);
    yield* t.orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle:super"),
      threadId: superThreadId,
    });
    yield* t.send(member, "settled-member:task");
    yield* t.finish(yield* t.runOf(member), "completed");
    assert.deepEqual(yield* t.wakesOf(superThreadId), []);
    const { thread } = yield* t.projections.getThreadRecords(superThreadId, []);
    assert.equal(thread.settledOverride, "settled");
  }).pipe(Effect.provide(layerWatch)),
);

it.effect(
  "a run the super thread started in a linked environment wakes it when it ends there",
  () =>
    Effect.gen(function* () {
      const t = yield* setup;
      const superThreadId = ThreadId.make("thread-remote-super");
      const remote = ThreadId.make("thread-remote-member");
      const remoteRunId = RunId.make("run:remote-member");
      yield* t.create(superThreadId, true);
      const watch = yield* SuperThreadMemberWatch.SuperThreadMemberWatch;
      const { sequence } = yield* t.orchestrator
        .dispatch({
          type: "super_thread.member.follow",
          commandId: CommandId.make("follow:remote"),
          threadId: superThreadId,
          run: { environmentId: box, threadId: remote, runId: remoteRunId },
        })
        .pipe(
          Effect.tap((result) =>
            Effect.forEach(result.storedEvents, ({ event }) => watch.handle(event), {
              discard: true,
            }),
          ),
          Effect.map((result) => ({ sequence: result.storedEvents[0]!.sequence })),
        );
      const followedOf = t.projections
        .getThreadRecords(superThreadId, [])
        .pipe(Effect.map(({ thread }) => thread.superThread?.following ?? []));
      assert.equal((yield* followedOf).length, 1);

      const woken = yield* t.orchestrator
        .streamStoredEventsFrom({
          threadId: superThreadId,
          afterSequence: sequence,
          eventType: "thread.tags-updated",
        })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "thread.tags-updated" &&
              event.payload.superThread?.following?.length === 0,
          ),
          Stream.runHead,
          Effect.forkScoped,
        );
      yield* Deferred.succeed(remoteRun, "completed");
      assert.isTrue(Option.isSome(yield* Fiber.join(woken)));
      const [wake] = yield* t.wakesOf(superThreadId);
      assert.include(
        wake!.message.text,
        `(threadId ${remote}, environmentId ${box}) completed its run.`,
      );
      // An idle super thread starts its wake at once.
      assert.notEqual(wake!.run.status, "queued");
      assert.deepEqual(wake!.message.notification, {
        source: { kind: "system" },
        outcome: "completed",
        summary: `${remote} completed`,
      });
      assert.deepEqual(yield* followedOf, []);
    }).pipe(Effect.provide(layerWatch), Effect.scoped),
);

it.effect(
  "an alarm wakes its idle super thread once per idle interval, until cleared or settled",
  () =>
    Effect.gen(function* () {
      const t = yield* setup;
      const superThreadId = ThreadId.make("thread-alarm-super");
      yield* t.create(superThreadId, true);
      const setAlarm = (key: string, everyMinutes: number | null) =>
        t.orchestrator
          .dispatch({
            type: "super_thread.alarm.set",
            commandId: CommandId.make(`alarm:${key}`),
            threadId: superThreadId,
            alarm: { everyMinutes, reason: "the API member's background deploy" },
          })
          .pipe(Effect.flatMap(t.observe));
      /** Advances the clock and returns the wake run the alarm started, once it is committed. */
      const ringAfter = Effect.fn("test.ringAfter")(function* (minutes: number) {
        const rung = yield* t.orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.created" &&
              event.threadId === superThreadId &&
              event.payload.userMessageId.startsWith("message:super-thread-wake:"),
          ),
          Stream.runHead,
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* TestClock.adjust(Duration.minutes(minutes));
        return Option.getOrThrow(yield* Fiber.join(rung));
      });

      yield* setAlarm("set", 30);
      yield* TestClock.adjust(Duration.minutes(29));
      assert.deepEqual(yield* t.wakesOf(superThreadId), []);
      yield* ringAfter(1);
      const [first] = yield* t.wakesOf(superThreadId);
      assert.equal(
        first!.message.text.split("\n")[0],
        "- Your alarm rang: nothing woke you for 30 minutes. You set it to watch: the API member's background deploy",
      );

      // The turn it started restarts the count.
      yield* TestClock.adjust(Duration.minutes(10));
      yield* t.finish(first!.run, "completed");
      yield* TestClock.adjust(Duration.minutes(29));
      assert.equal((yield* t.wakesOf(superThreadId)).length, 1);
      yield* ringAfter(1);
      const [, second] = yield* t.wakesOf(superThreadId);
      yield* t.finish(second!.run, "completed");

      yield* setAlarm("clear", null);
      yield* TestClock.adjust(Duration.hours(3));
      assert.equal((yield* t.wakesOf(superThreadId)).length, 2);

      yield* setAlarm("again", 30);
      yield* t.orchestrator
        .dispatch({
          type: "thread.settle",
          commandId: CommandId.make("settle:alarm-super"),
          threadId: superThreadId,
        })
        .pipe(Effect.flatMap(t.observe));
      yield* TestClock.adjust(Duration.hours(3));
      assert.equal((yield* t.wakesOf(superThreadId)).length, 2);
    }).pipe(Effect.provide(layerWatch), Effect.scoped),
);

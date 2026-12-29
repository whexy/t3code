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
  TurnItemId,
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
import type { ThreadWaitAnyResult } from "../mcp/toolkits/threadWaitAny/tools.ts";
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
/** A second run of that member, which stays queued behind the first. */
const remoteQueuedRunId = RunId.make("run:remote-member-queued");
/** What it answers each time a follower looks for a request of that member. */
const remoteLooks = Array.from({ length: 6 }, () => Deferred.makeUnsafe<ThreadWaitAnyResult>());
const looksByFiber = new Map<number, number>();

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
      call: () =>
        Effect.withFiber((fiber) => {
          const look = looksByFiber.get(fiber.id) ?? 0;
          looksByFiber.set(fiber.id, look + 1);
          return Deferred.await(remoteLooks[look]!);
        }) as never,
      waitForThread: (_scope, _environmentId, input) =>
        input.runId === remoteQueuedRunId
          ? Effect.never
          : Deferred.await(remoteRun).pipe(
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
      // A secret card asks the person without a runtime request.
      yield* t.orchestrator
        .dispatch({
          type: "secret_request.record",
          commandId: CommandId.make("secret:second"),
          threadId: second,
          runId: secondRun.id,
          nodeId: secondRun.rootNodeId!,
          turnItemId: TurnItemId.make("secret:second"),
          label: "API key",
          reason: "To deploy",
          secretStatus: "pending",
        })
        .pipe(Effect.flatMap(t.observe));
      yield* t.finish(secondRun, "failed");
      const [wake, ...others] = yield* t.wakesOf(superThreadId);
      assert.deepEqual(others, []);
      assert.equal(wake!.run.status, "queued");
      assert.deepEqual(
        wake!.message.text.split("\n").filter((line) => line.startsWith("- ")),
        [
          `- "${lead}" (threadId ${lead}, environmentId ${here}) completed its run.`,
          `- "${second}" (threadId ${second}, environmentId ${here}) is waiting for the user to answer an approval or a question.`,
          `- "${second}" (threadId ${second}, environmentId ${here}) is waiting for the user to answer an approval or a question.`,
          `- "${second}" (threadId ${second}, environmentId ${here}) failed.`,
        ],
      );
      assert.deepEqual(wake!.message.notification, {
        source: { kind: "system" },
        outcome: "updated",
        summary: "4 launched threads changed state",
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
  "a run the super thread started in a linked environment wakes it once when it asks the person and when it ends",
  () =>
    Effect.gen(function* () {
      const t = yield* setup;
      const superThreadId = ThreadId.make("thread-remote-super");
      const remote = ThreadId.make("thread-remote-member");
      const remoteRunId = RunId.make("run:remote-member");
      yield* t.create(superThreadId, true);
      const run = { environmentId: box, threadId: remote, runId: remoteRunId };
      const queuedRun = { ...run, runId: remoteQueuedRunId };
      const follow = (followedRun: typeof run) =>
        t.orchestrator
          .dispatch({
            type: "super_thread.member.follow",
            commandId: CommandId.make(`follow:${followedRun.runId}`),
            threadId: superThreadId,
            run: followedRun,
          })
          .pipe(Effect.tap(t.observe));
      yield* follow(run);
      const followed = yield* follow(queuedRun);
      const followedOf = t.projections
        .getThreadRecords(superThreadId, [])
        .pipe(Effect.map(({ thread }) => thread.superThread?.following ?? []));
      assert.equal((yield* followedOf).length, 2);

      let sequence = followed.storedEvents[0]!.sequence;
      /** Waits for the next change of the followed runs, and returns them. */
      const nextFollowed = Effect.gen(function* () {
        const changed = yield* t.orchestrator
          .streamStoredEventsFrom({
            threadId: superThreadId,
            afterSequence: sequence,
            eventType: "thread.tags-updated",
          })
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
        sequence = changed.sequence;
        return changed.event.type === "thread.tags-updated"
          ? changed.event.payload.superThread?.following
          : undefined;
      });
      const nothing = { ready: [], cursor: "m:a", timedOut: true };
      const asked = {
        ready: [{ threadId: remote, runId: remoteRunId, status: "waiting", request: "command" }],
        cursor: "m:a",
        timedOut: false,
      } satisfies ThreadWaitAnyResult;
      yield* Deferred.succeed(remoteLooks[0]!, asked);
      // Both followers see the one request; the second adds no wake.
      assert.deepEqual(yield* nextFollowed, [{ ...run, waiting: true }, queuedRun]);
      const [askedWake] = yield* t.wakesOf(superThreadId);
      assert.include(askedWake!.message.text, "is waiting for the user to answer");
      yield* t.finish(askedWake!.run, "completed");
      // Quiet with the request still open, then quiet once it is answered.
      for (const [index, seen] of [nothing, asked, nothing, nothing].entries()) {
        yield* Deferred.succeed(remoteLooks[index + 1]!, seen);
      }
      // Each follower reports that its run goes on.
      yield* nextFollowed;
      assert.deepEqual(yield* nextFollowed, [run, queuedRun]);
      assert.lengthOf(yield* t.wakesOf(superThreadId), 1);

      yield* Deferred.succeed(remoteRun, "completed");
      assert.deepEqual(yield* nextFollowed, [queuedRun]);
      const wakes = yield* t.wakesOf(superThreadId);
      assert.lengthOf(wakes, 2);
      const wake = wakes.find(({ run }) => run.id !== askedWake!.run.id);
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
      assert.deepEqual(yield* followedOf, [queuedRun]);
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
      // The alarm comes due before the watch hears of the settle, and rings nothing.
      yield* t.orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("settle:alarm-super"),
        threadId: superThreadId,
      });
      yield* TestClock.adjust(Duration.hours(3));
      assert.equal((yield* t.wakesOf(superThreadId)).length, 2);

      // Reopened without a new turn, it still rings.
      yield* t.orchestrator.dispatch({
        type: "thread.unsettle",
        commandId: CommandId.make("unsettle:alarm-super"),
        threadId: superThreadId,
        reason: "user",
      });
      yield* ringAfter(1);
      assert.equal((yield* t.wakesOf(superThreadId)).length, 3);
    }).pipe(Effect.provide(layerWatch), Effect.scoped),
);

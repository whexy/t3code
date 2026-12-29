import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type {
  ThreadWaitAnyInput,
  ThreadWaitAnyResult,
} from "../mcp/toolkits/threadWaitAny/tools.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { cursorKey, waitForAnyThread } from "./threadWaitAny.ts";

const instanceId = ProviderInstanceId.make("codex");
const here = EnvironmentId.make("environment:here");
const box = EnvironmentId.make("environment:box");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process in these tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestration = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-wait-any" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);
const layerThreads = ThreadManagementService.layer.pipe(
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
);
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: here,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "thread-wait-any",
  thread: undefined,
  client: undefined,
};

type Forwarded = { readonly environmentId: EnvironmentId; readonly params: unknown };

/** A linked environment that answers each forwarded wait from `answers`, in order. */
const layerTest = (answers: Array<ThreadWaitAnyResult> = [], forwarded: Array<Forwarded> = []) =>
  Layer.mergeAll(
    layerThreads,
    Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
    // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the peer link reaches another machine; the orchestrator, projections and thread service here are real
    Layer.mock(PeerForwarding.PeerForwarding)({
      call: (_scope, _tool, environmentId, params) =>
        Effect.sync(() => {
          forwarded.push({ environmentId, params });
          return answers.shift() as never;
        }),
    }),
  ).pipe(Layer.provideMerge(layerOrchestration));

const setup = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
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
  /** A thread with a run in flight. */
  const start = Effect.fn("test.start")(function* (name: string) {
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${name}`),
      threadId,
      projectId: ProjectId.make("project:select"),
      title: name,
      modelSelection: { instanceId, model: "gpt-5.1-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* send(threadId, name);
    return threadId;
  });
  const runOf = (threadId: ThreadId) =>
    projections
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.map(({ runs }) => runs.toSorted((a, b) => b.ordinal - a.ordinal)[0]!));
  const update = Effect.fn("test.update")(function* (
    threadId: ThreadId,
    status: OrchestrationV2Run["status"],
  ) {
    const run = yield* runOf(threadId);
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`event:${run.id}:${status}`),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: yield* DateTime.now,
          payload: { ...run, status },
        } satisfies OrchestrationV2DomainEvent,
      ],
    });
    return run.id;
  });
  const ask = Effect.fn("test.ask")(function* (threadId: ThreadId) {
    const run = yield* update(threadId, "running");
    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`event:${run}:ask`),
          type: "runtime-request.updated",
          threadId,
          runId: run,
          occurredAt: now,
          payload: {
            id: RuntimeRequestId.make(`request:${run}`),
            nodeId: runs.find((candidate) => candidate.id === run)!.rootNodeId!,
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: now,
            resolvedAt: null,
          },
        } satisfies OrchestrationV2DomainEvent,
      ],
    });
  });
  /** A tool call the provider runs in the background of the thread's latest run. */
  const tool = Effect.fn("test.tool")(function* (
    threadId: ThreadId,
    status: OrchestrationV2TurnItem["status"],
  ) {
    const run = yield* runOf(threadId);
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`event:${run.id}:tool:${status}`),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`tool:${run.id}`),
            threadId,
            runId: run.id,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 100,
            status,
            title: "Long job",
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "dynamic_tool",
            toolName: "long_job",
            input: {},
          },
        } satisfies OrchestrationV2DomainEvent,
      ],
    });
  });
  /** A card asking the person to link an environment, which the agent does not wait for. */
  const linkCard = Effect.fn("test.linkCard")(function* (threadId: ThreadId) {
    const run = yield* runOf(threadId);
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`event:${run.id}:link`),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`link:${run.id}`),
            threadId,
            runId: run.id,
            nodeId: run.rootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 100,
            status: "waiting",
            title: "Link environment",
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "link_request",
            reason: "To reach the box",
            linkStatus: "pending",
          },
        } satisfies OrchestrationV2DomainEvent,
      ],
    });
  });
  /** The parent's task for a child, with its result once it has one. */
  const delegate = Effect.fn("test.delegate")(function* (
    parentId: ThreadId,
    childId: ThreadId,
    result: string | null,
  ) {
    const run = yield* runOf(parentId);
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`event:${childId}:task:${result}`),
          type: "subagent.updated",
          threadId: parentId,
          runId: run.id,
          occurredAt: now,
          payload: {
            id: NodeId.make(`task:${childId}`),
            threadId: parentId,
            runId: run.id,
            parentNodeId: run.rootNodeId!,
            origin: "app_owned",
            createdBy: "agent",
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: instanceId,
            providerThreadId: null,
            childThreadId: childId,
            nativeTaskRef: null,
            prompt: "Work",
            title: null,
            model: null,
            completionWake: "always",
            status: result === null ? "running" : "completed",
            result,
            startedAt: now,
            completedAt: result === null ? null : now,
            updatedAt: now,
          },
        } satisfies OrchestrationV2DomainEvent,
      ],
    });
  });
  const select = (
    threads: ReadonlyArray<ThreadId>,
    options: Omit<ThreadWaitAnyInput, "threads"> = {},
  ) => waitForAnyThread({ threads: threads.map((threadId) => ({ threadId })), ...options });
  return { send, start, update, ask, tool, linkCard, delegate, select };
});

/** Forks a wait and lets it get past its first read, so only a later event can end it. */
const blocked = <A, E, R>(wait: Effect.Effect<A, E, R>) =>
  wait.pipe(
    Effect.forkChild,
    Effect.tap(() => TestClock.adjust(Duration.millis(1))),
  );

const statuses = (result: ThreadWaitAnyResult) =>
  result.ready.map(({ threadId, status }) => [threadId, status]);

it.effect("wakes on the first thread with an outcome and delivers each outcome once", () =>
  Effect.gen(function* () {
    const t = yield* setup;
    const [a, b, c] = [yield* t.start("a"), yield* t.start("b"), yield* t.start("c")];

    const first = yield* t.select([a, b, c]).pipe(Effect.forkChild);
    yield* t.update(b, "completed");
    const woke = yield* Fiber.join(first);
    assert.deepEqual(statuses(woke), [[b, "completed"]]);
    assert.isFalse(woke.timedOut);

    // B's outcome is in the cursor, so the next call waits for another one.
    const second = yield* t.select([a, b, c], { cursor: woke.cursor }).pipe(Effect.forkChild);
    yield* t.update(a, "failed");
    const next = yield* Fiber.join(second);
    assert.deepEqual(statuses(next), [[a, "failed"]]);

    // A follow-up run on B is a new outcome once it ends, and not before.
    yield* t.send(b, "b:follow-up");
    const third = yield* t.select([a, b, c], { cursor: next.cursor }).pipe(Effect.forkChild);
    yield* t.update(b, "completed");
    assert.deepEqual(statuses(yield* Fiber.join(third)), [[b, "completed"]]);
  }).pipe(Effect.provide(layerTest())),
);

it.effect("returns every thread already ready in one result, in the order asked", () =>
  Effect.gen(function* () {
    const t = yield* setup;
    const [a, b, c] = [yield* t.start("a"), yield* t.start("b"), yield* t.start("c")];
    yield* t.update(c, "completed");
    yield* t.update(a, "cancelled");

    const result = yield* t.select([a, b, c]);
    assert.deepEqual(statuses(result), [
      [a, "cancelled"],
      [c, "completed"],
    ]);
  }).pipe(Effect.provide(layerTest())),
);

it.effect("reports a question once, then how its run ends while the question stays open", () =>
  Effect.gen(function* () {
    const t = yield* setup;
    const [a, b] = [yield* t.start("a"), yield* t.start("b")];
    const asks = (result: ThreadWaitAnyResult) =>
      result.ready.map(({ threadId, status, request }) => [threadId, status, request]);

    const first = yield* blocked(t.select([a, b]));
    yield* t.ask(a);
    const asking = yield* Fiber.join(first);
    assert.deepEqual(asks(asking), [[a, "waiting", "user_input"]]);

    const second = yield* t.select([a, b], { cursor: asking.cursor }).pipe(Effect.forkChild);
    yield* t.update(b, "completed");
    const other = yield* Fiber.join(second);
    assert.deepEqual(asks(other), [[b, "completed", undefined]]);

    const third = yield* blocked(t.select([a, b], { cursor: other.cursor }));
    yield* t.update(a, "failed");
    const failed = yield* Fiber.join(third);
    assert.deepEqual(asks(failed), [[a, "failed", "user_input"]]);

    const c = yield* t.start("c");
    yield* t.linkCard(c);
    const card = yield* t.select([a, b, c], { cursor: failed.cursor });
    assert.deepEqual(asks(card), [[c, "waiting", "user_input"]]);
    const fourth = yield* blocked(t.select([a, b, c], { cursor: card.cursor }));
    yield* t.update(c, "completed");
    assert.deepEqual(asks(yield* Fiber.join(fourth)), [[c, "completed", "user_input"]]);
  }).pipe(Effect.provide(layerTest())),
);

it.effect("wakes when background work that outlived its run ends", () =>
  Effect.gen(function* () {
    const t = yield* setup;
    const a = yield* t.start("a");
    yield* t.tool(a, "running");
    yield* t.update(a, "completed");

    const waiting = yield* blocked(t.select([a]));
    yield* t.tool(a, "completed");
    assert.deepEqual(statuses(yield* Fiber.join(waiting)), [[a, "completed"]]);
  }).pipe(Effect.provide(layerTest())),
);

it.effect("a timeout tells the caller to end its turn only when a completion will wake it", () =>
  Effect.gen(function* () {
    const t = yield* setup;
    const [parent, a, b] = [yield* t.start("parent"), yield* t.start("a"), yield* t.start("b")];
    yield* t.delegate(parent, a, null);
    yield* t.delegate(parent, b, null);
    const timeOut = Effect.fnUntraced(function* (cursor: string) {
      const waiting = yield* t.select([a, b], { cursor, timeoutMs: 1_000 }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          ...scope,
          thread: {
            threadId: parent,
            providerSessionId: ProviderSessionId.make("session:parent"),
            providerInstanceId: instanceId,
          },
        }),
        Effect.forkChild,
      );
      yield* TestClock.adjust(Duration.millis(1_000));
      const result: ThreadWaitAnyResult = yield* Fiber.join(waiting);
      return result;
    });

    yield* t.update(a, "completed");
    yield* t.delegate(parent, a, "Done");
    const seen = yield* t.select([a, b]);
    assert.isDefined((yield* timeOut(seen.cursor)).next);

    // B now works on something that is not its task, such as a scheduled run.
    yield* t.delegate(parent, b, "Done");
    const untracked = yield* timeOut(seen.cursor);
    assert.isTrue(untracked.timedOut);
    assert.isUndefined(untracked.next);
  }).pipe(Effect.provide(layerTest())),
);

it.effect("times out without delivering an outcome the cursor has seen", () =>
  Effect.gen(function* () {
    const t = yield* setup;
    const [a, b] = [yield* t.start("a"), yield* t.start("b")];
    yield* t.update(a, "completed");
    const seen = yield* t.select([a, b]);

    const waiting = yield* t
      .select([a, b], { cursor: seen.cursor, timeoutMs: 60_000 })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust(Duration.millis(60_000));
    const result = yield* Fiber.join(waiting);
    assert.deepEqual(result, { ready: [], cursor: seen.cursor, timedOut: true });
  }).pipe(Effect.provide(layerTest())),
);

it.effect("rejects an unknown thread and a cursor it did not return", () =>
  Effect.gen(function* () {
    const t = yield* setup;
    const a = yield* t.start("a");
    const missing = yield* t.select([a, ThreadId.make("thread:missing")]).pipe(Effect.flip);
    assert.equal(missing.code, "thread_not_found");
    const forged = yield* t.select([a], { cursor: "not a cursor" }).pipe(Effect.flip);
    assert.equal(forged.code, "invalid_request");
  }).pipe(Effect.provide(layerTest())),
);

const remoteThread = ThreadId.make("thread:on-box");
const remoteRun = RunId.make("run:on-box");
const forwarded: Array<Forwarded> = [];

it.effect("forwards a linked thread's wait there and merges its outcome and cursor", () =>
  Effect.gen(function* () {
    const t = yield* setup;
    const a = yield* t.start("a");
    const result = yield* waitForAnyThread({
      threads: [{ threadId: a }, { threadId: remoteThread, environmentId: box }],
    });
    assert.deepEqual(result.ready, [
      { threadId: remoteThread, environmentId: box, runId: remoteRun, status: "completed" },
    ]);
    assert.equal(result.cursor, `${cursorKey(remoteThread)}:out1`);
    // Each call goes there as a local wait, carrying only that environment's cursor entries.
    assert.deepEqual(
      forwarded.map(({ environmentId, params }) => [environmentId, params]),
      [
        [
          box,
          {
            threads: [{ threadId: remoteThread }],
            cursor: "",
            timeoutMs: 30_000,
          },
        ],
        [
          box,
          {
            threads: [{ threadId: remoteThread }],
            cursor: "",
            timeoutMs: 30_000,
          },
        ],
      ],
    );
  }).pipe(
    Effect.provide(
      layerTest(
        [
          { ready: [], cursor: "", timedOut: true },
          {
            ready: [{ threadId: remoteThread, runId: remoteRun, status: "completed" }],
            cursor: `${cursorKey(remoteThread)}:out1`,
            timedOut: false,
          },
        ],
        forwarded,
      ),
    ),
  ),
);

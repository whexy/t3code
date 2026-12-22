/* oxlint-disable t3code/no-mock-soup-in-tests -- the real orchestrator and projections run in memory; only what reaches outside the process (git, projects on disk, source control, the peer link) and the environment identity are stubbed */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  SuperThreadMap,
  SuperThreadMapNode,
  SuperThreadMapUpdate,
  SuperThreadPendingLaunch,
} from "@t3tools/contracts/superThread";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as SuperThreadLaunches from "./superThreadLaunches.ts";
import { ReplayRetrySchedule, replayPendingLaunches } from "./superThreadLaunches.ts";
import { memberSuperThread } from "./superThreadGroup.ts";
import { migrateSuperThreads } from "./superThreadMigration.ts";
import { applySuperThreadMapUpdate, superThreadCreateRefusal } from "./superThreadState.ts";

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const driver = ProviderDriverKind.make("codex");

const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: { driverKind: driver, continuationKey: "codex:test" },
  displayName: "Codex test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter: {
    instanceId: modelSelection.instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("no session starts in these tests"),
  } as ProviderAdapter.ProviderAdapter["Service"],
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerPlatform = Layer.mergeAll(
  Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
    runForThread: () => Effect.succeed({ status: "no-script" }),
  }),
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("no source control in these tests"),
  }),
);
const layerServerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-super-thread-" });

const layerTest = Layer.mergeAll(RuntimeLayer.layer, ProjectionStore.layer).pipe(
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(
    CheckpointStore.layer.pipe(
      Layer.provide(VcsDriverRegistry.layer),
      Layer.provide(VcsProcess.layer),
      Layer.provide(layerServerConfig),
      Layer.provide(layerPlatform),
    ),
  ),
  Layer.provide(layerServerConfig),
  Layer.provideMerge(ServerSettings.layerTest({ threadGroupsEnabled: true })),
  Layer.provide(
    Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
      getInstance: (instanceId) =>
        Effect.succeed(instanceId === providerInstance.instanceId ? providerInstance : undefined),
      listInstances: Effect.succeed([providerInstance]),
      listUnavailable: Effect.succeed([]),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.never,
    }),
  ),
  Layer.provide(Layer.mock(GitWorkflow.GitWorkflowService)({})),
  Layer.provide(layerNoTaskFolders),
  Layer.provide(Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone })),
  Layer.provide(ModelManifest.layerTest),
  Layer.provide(layerPlatform),
);

it.layer(layerTest)("super threads", (it) => {
  const create = (
    orchestrator: Orchestrator.OrchestratorV2["Service"],
    threadId: ThreadId,
    options: { readonly superThread?: true; readonly group?: ThreadGroup } = {},
  ) =>
    orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId: ProjectId.make("project:super"),
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      ...options,
    });

  it.effect(
    "a super thread can be created directly, its group holds its members and its map stays off the shell",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const superThreadId = ThreadId.make("thread-super");
        const ordinaryThreadId = ThreadId.make("thread-ordinary");
        yield* create(orchestrator, superThreadId, { superThread: true });
        yield* create(orchestrator, ordinaryThreadId);
        const stateOf = (threadId: ThreadId) =>
          orchestrator.getThreadProjection(threadId).pipe(Effect.map((p) => p.thread.superThread));
        assert.deepEqual(yield* stateOf(superThreadId), { members: [] });
        assert.isUndefined(yield* stateOf(ordinaryThreadId));
        // A group id names its super thread, so an id it cannot hold is refused.
        assert.instanceOf(
          yield* create(orchestrator, ThreadId.make("thread:unnameable"), {
            superThread: true,
          }).pipe(Effect.flip),
          Orchestrator.OrchestratorDispatchError,
        );

        const shellOf = (threadId: ThreadId) =>
          orchestrator
            .getShellSnapshot()
            .pipe(Effect.map((shell) => shell.threads.find((thread) => thread.id === threadId)!));
        const createdShell = yield* shellOf(superThreadId);
        yield* TestClock.adjust("1 minute");

        const remote = {
          environmentId: EnvironmentId.make("environment:box"),
          threadId: ThreadId.make("thread-remote"),
        };
        const updateMap = (commandId: string, threadId: ThreadId, update: SuperThreadMapUpdate) =>
          orchestrator.dispatch({
            type: "super_thread.map.update",
            commandId: CommandId.make(commandId),
            threadId,
            update,
          });
        yield* updateMap("map:1", superThreadId, {
          reason: "Plan the rollout",
          goal: "Ship v2",
          upsertNodes: [{ id: "api", title: "Ship the API", status: "active", threads: [remote] }],
        });
        const now = yield* DateTime.now;
        assert.deepEqual((yield* stateOf(superThreadId))?.map, {
          goal: "Ship v2",
          nodes: [{ id: "api", title: "Ship the API", status: "active", threads: [remote] }],
          edges: [],
          revision: 1,
          updatedAt: DateTime.formatIso(now),
          changes: [
            {
              revision: 1,
              reason: "Plan the rollout",
              at: DateTime.formatIso(now),
              added: ["api"],
              removed: [],
            },
          ],
        });
        assert.instanceOf(
          yield* updateMap("map:ordinary", ordinaryThreadId, { reason: "Not mine" }).pipe(
            Effect.flip,
          ),
          Orchestrator.OrchestratorDispatchError,
        );

        const shell = yield* shellOf(superThreadId);
        // Older clients read members from the shell; the group holds them now.
        assert.deepEqual(shell.superThread, { members: [] });
        // The map is not activity, so the thread keeps its place in lists.
        assert.deepEqual(shell.updatedAt, createdShell.updatedAt);
        assert.isUndefined((yield* shellOf(ordinaryThreadId)).superThread);

        // A member is a thread in the super thread's group, which awareness carries to keep it quiet.
        const memberThreadId = ThreadId.make("thread-member");
        const group = { id: `super-${superThreadId}`, name: "Super" };
        yield* create(orchestrator, memberThreadId, { group });
        assert.deepEqual((yield* shellOf(memberThreadId)).group, group);
        const awareness = yield* orchestrator.getAgentAwarenessSnapshot(memberThreadId);
        assert.deepEqual(awareness.threads[0]?.group, group);

        // The settle cascade guards a member that has no run yet with `null`.
        const settle = (commandId: string, expectedLatestRunId: RunId | null) =>
          orchestrator.dispatch({
            type: "thread.settle",
            commandId: CommandId.make(commandId),
            threadId: ordinaryThreadId,
            expectedLatestRunId,
          });
        assert.instanceOf(
          yield* settle("settle:stale", RunId.make("run:elsewhere")).pipe(Effect.flip),
          Orchestrator.OrchestratorDispatchError,
        );
        yield* settle("settle:no-run", null);
        assert.equal((yield* shellOf(ordinaryThreadId)).settledOverride, "settled");
      }),
  );

  it.effect(
    "a restart replays a forwarded launch its handler never finished, once, with the key it went out with",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const box = EnvironmentId.make("environment:box");
        const superThreadId = ThreadId.make("thread-super-replay");
        yield* create(orchestrator, superThreadId, { superThread: true });
        const pending = (clientRequestId: string): SuperThreadPendingLaunch => ({
          environmentId: box,
          requestNamespace: "provider-session:before-restart",
          clientRequestId,
          input: { title: clientRequestId, message: "Go", clientRequestId },
        });
        // What the handlers wrote before E1 went down: each launch, before it was forwarded.
        for (const launch of [pending("lands"), pending("refused")]) {
          yield* orchestrator.dispatch({
            type: "super_thread.launch.pending",
            commandId: CommandId.make(`replay:pending:${launch.clientRequestId}`),
            threadId: superThreadId,
            launch,
          });
        }

        const sent: Array<{ readonly namespace: string; readonly key: unknown }> = [];
        const joined: Array<{ readonly threadId: unknown; readonly groupId: unknown }> = [];
        let unreachable = 1;
        const replay = replayPendingLaunches().pipe(
          Effect.provide(
            SuperThreadLaunches.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.mock(PeerForwarding.PeerForwarding)({
                    call: (scope, _tool, _environmentId, params) =>
                      Effect.suspend(() => {
                        const input = params as {
                          readonly clientRequestId?: string;
                          readonly action?: string;
                          readonly threadId?: string;
                          readonly group?: ThreadGroup;
                        };
                        if (input.action === "group") {
                          joined.push({ threadId: input.threadId, groupId: input.group?.id });
                          return Effect.succeed({} as never);
                        }
                        sent.push({
                          namespace: scope.requestNamespace,
                          key: input.clientRequestId,
                        });
                        if (input.clientRequestId === "refused")
                          return Effect.fail(
                            new OrchestratorMcpFailure({ code: "invalid_request", message: "No." }),
                          );
                        if (unreachable-- > 0)
                          return Effect.fail(
                            new OrchestratorMcpFailure({
                              code: "orchestration_error",
                              message: "The linked environment stopped answering.",
                            }),
                          );
                        return Effect.succeed({
                          threadId: ThreadId.make("thread-landed"),
                          runId: null,
                        } as never);
                      }),
                  }),
                  Layer.mock(ServerEnvironment.ServerEnvironment)({
                    getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:here")),
                  }),
                ),
              ),
            ),
          ),
          Effect.provideService(ReplayRetrySchedule, Schedule.recurs(3)),
        );
        yield* replay;

        // An unreachable link is retried; a refusal ends its launch. The launched thread joins
        // the super thread's group there.
        const state = (yield* orchestrator.getThreadProjection(superThreadId)).thread.superThread;
        assert.deepEqual(state, { members: [] });
        assert.deepEqual(joined, [
          { threadId: ThreadId.make("thread-landed"), groupId: `super-${superThreadId}` },
        ]);
        assert.sameDeepMembers(sent, [
          { namespace: "provider-session:before-restart", key: "refused" },
          { namespace: "provider-session:before-restart", key: "lands" },
          { namespace: "provider-session:before-restart", key: "lands" },
        ]);

        // Nothing is left pending, so the next restart sends nothing.
        sent.length = 0;
        yield* replay;
        assert.deepEqual(sent, []);
      }),
  );

  it.effect(
    "a super thread from before groups moves into its group with its members here, once",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const sql = yield* SqlClient.SqlClient;
        const here = EnvironmentId.make("environment:here");
        const superThreadId = ThreadId.make("thread-legacy-super");
        const member = ThreadId.make("thread-legacy-member");
        const kept = ThreadId.make("thread-legacy-kept");
        const launched = ThreadId.make("thread-legacy-launched");
        const mine = { id: "mine", name: "Mine" };
        // Thread groups put the super thread and a later launch in a group of their own.
        const launchGroup = { id: "launch-group", name: "Launches" };
        yield* create(orchestrator, superThreadId, { superThread: true, group: launchGroup });
        yield* create(orchestrator, member);
        yield* create(orchestrator, launched, { group: launchGroup });
        yield* create(orchestrator, kept, { group: mine });
        // What an older server wrote: the member list on the super thread.
        const members = [
          { environmentId: here, threadId: member },
          { environmentId: here, threadId: kept },
          { environmentId: EnvironmentId.make("environment:box"), threadId: ThreadId.make("x") },
        ];
        yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET payload_json = json_set(payload_json, '$.superThread.members', json(${JSON.stringify(members)}))
          WHERE thread_id = ${superThreadId}
        `;

        const migrate = migrateSuperThreads().pipe(
          Effect.provide(
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed(here),
            }),
          ),
        );
        yield* migrate;
        yield* migrate;

        const groupOf = (threadId: ThreadId) =>
          orchestrator.getThreadProjection(threadId).pipe(Effect.map((p) => p.thread.group?.id));
        assert.equal(yield* groupOf(superThreadId), `super-${superThreadId}`);
        assert.equal(yield* groupOf(member), `super-${superThreadId}`);
        // A person's own group wins over the old list.
        assert.equal(yield* groupOf(kept), "mine");
        assert.equal(yield* groupOf(launched), `super-${superThreadId}`);
        assert.deepEqual(
          (yield* orchestrator.getThreadProjection(superThreadId)).thread.superThread,
          { members: [] },
        );
      }),
  );
});

describe("super thread creation", () => {
  it.effect("needs Thread groups on this machine", () =>
    Effect.gen(function* () {
      const command = { threadId: ThreadId.make("thread-super"), superThread: true as const };
      assert.match(
        (yield* superThreadCreateRefusal(command, Effect.succeed(false))) ?? "",
        /Thread groups/,
      );
      assert.isUndefined(yield* superThreadCreateRefusal(command, Effect.succeed(true)));
    }),
  );
});

it("a subagent carrying its parent's super group is not a member", () => {
  const superThreadId = ThreadId.make("thread-super");
  const group = { id: `super-${superThreadId}`, name: "Goal" };
  const lineage = (relationshipToParent: "fork" | "subagent" | null) => ({
    parentThreadId: relationshipToParent === null ? null : superThreadId,
    relationshipToParent,
    rootThreadId: superThreadId,
  });
  const thread = (id: string, relationshipToParent: "fork" | "subagent" | null) => ({
    id: ThreadId.make(id),
    group,
    lineage: lineage(relationshipToParent),
  });
  assert.equal(memberSuperThread(thread("thread-member", null)), superThreadId);
  assert.isUndefined(memberSuperThread(thread("thread-subagent", "subagent")));
  assert.isUndefined(memberSuperThread(thread(superThreadId, null)));
});

describe("task map updates", () => {
  const member = {
    environmentId: EnvironmentId.make("environment:here"),
    threadId: ThreadId.make("thread:member"),
  };
  const node = (id: string, extra: Partial<SuperThreadMapNode> = {}): SuperThreadMapNode => ({
    id,
    title: id.toUpperCase(),
    status: "planned",
    ...extra,
  });
  const apply = (current: SuperThreadMap | undefined, update: SuperThreadMapUpdate, at = "t2") => {
    const next = applySuperThreadMapUpdate(current, update, at);
    if ("refused" in next) throw new Error(next.refused);
    return next;
  };
  const first = apply(
    undefined,
    {
      reason: "Plan",
      goal: "Ship",
      upsertNodes: [node("a"), node("b"), node("c")],
      upsertEdges: [
        { from: "a", to: "b", kind: "depends" },
        { from: "b", to: "c", kind: "relates" },
      ],
    },
    "t1",
  );

  it("patches by id, keeps each node's place and removes a node's edges with it", () => {
    const next = apply(first, {
      reason: "Split b",
      upsertNodes: [node("a", { status: "done" }), node("d")],
      removeNodes: ["b", "missing"],
    });
    assert.deepEqual(
      next.nodes.map((n) => [n.id, n.status]),
      [
        ["a", "done"],
        ["c", "planned"],
        ["d", "planned"],
      ],
    );
    assert.deepEqual(next.edges, []);
    assert.equal(next.goal, "Ship");
    assert.equal(next.revision, 2);
    assert.deepEqual(next.changes.at(-1), {
      revision: 2,
      reason: "Split b",
      at: "t2",
      added: ["d"],
      removed: [{ id: "b", title: "B" }],
    });
  });

  it("refuses edges to missing nodes and self edges", () => {
    const refusal = (update: SuperThreadMapUpdate) => {
      const next = applySuperThreadMapUpdate(first, update, "t2");
      return "refused" in next ? next.refused : null;
    };
    assert.match(
      refusal({ reason: "x", upsertEdges: [{ from: "a", to: "zz", kind: "depends" }] }) ?? "",
      /not on the map/,
    );
    assert.match(
      refusal({ reason: "x", upsertEdges: [{ from: "a", to: "a", kind: "relates" }] }) ?? "",
      /itself/,
    );
    assert.isNull(refusal({ reason: "x", upsertNodes: [node("a", { threads: [member] })] }));
  });

  it("starts over on reset without reusing a revision, and keeps the last 20 changes", () => {
    const reset = apply(first, { reason: "New task", reset: true, upsertNodes: [node("x")] });
    assert.deepEqual(
      reset.nodes.map((n) => n.id),
      ["x"],
    );
    assert.equal(reset.goal, "");
    assert.equal(reset.revision, 2);
    assert.deepEqual(
      reset.changes.map((change) => change.revision),
      [2],
    );
    let map = reset;
    for (let i = 0; i < 25; i++) map = apply(map, { reason: `step ${i}` });
    assert.equal(map.changes.length, 20);
    assert.equal(map.changes[0]?.revision, 8);
  });
});

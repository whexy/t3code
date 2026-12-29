/* oxlint-disable t3code/no-mock-soup-in-tests -- the toolkit is tested at its boundary: it records the calls it makes to the launch, thread and peer services it delegates to */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  ThreadGroup,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { Project as ProjectRecord } from "@t3tools/contracts/project";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  SuperThreadMapUpdate,
  SuperThreadPendingLaunch,
} from "@t3tools/contracts/superThread";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as RemoteDelegation from "../../../peer/RemoteDelegation.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import * as ProjectHandlers from "../project/handlers.ts";
import { ProjectToolkit } from "../project/tools.ts";
import * as SuperThreadHandlers from "./handlers.ts";
import { SuperThreadToolkit } from "./tools.ts";

const here = EnvironmentId.make("environment:here");
const box = EnvironmentId.make("environment:box");
const projectId = ProjectId.make("project:super");
const codex = ProviderInstanceId.make("codex");
const superThreadId = ThreadId.make("thread-super");
const superGroup = { id: `super-${superThreadId}`, name: "Coordinator" };
const ordinaryThreadId = ThreadId.make("thread:ordinary");
const remoteThreadId = ThreadId.make("thread:remote-launch");

const callerShell = (threadId: ThreadId): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(threadId),
  projectId,
  ...(threadId === superThreadId ? { superThread: { members: [] } } : {}),
});

const scopeOf = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: here,
  requestNamespace: `provider:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider:${threadId}`,
    providerInstanceId: codex,
    superThread: threadId === superThreadId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

type Step =
  | { readonly kind: "dispatch"; readonly command: OrchestrationV2ServerCommand }
  | {
      readonly kind: "launch";
      readonly threadId: ThreadId | undefined;
      readonly group?: ThreadGroup | undefined;
    }
  | {
      readonly kind: "forward";
      readonly environmentId: EnvironmentId;
      readonly clientRequestId?: string | undefined;
    }
  | {
      readonly kind: "join";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly groupId: string;
    };

/** How the linked environment answers: the launch, then the group join. */
type Linked = "answers" | "refuses" | "drops-reply" | "drops-join";

const toolHarness = (
  caller: ThreadId,
  linked: Linked = "answers",
  scope = scopeOf(caller),
  shells: ReadonlyArray<OrchestrationV2ThreadShell> = [],
) => {
  const steps: Array<Step> = [];
  const link = { answer: linked, readsFailOnceAnswered: false };
  let readsFail = false;
  let pendingLaunches: ReadonlyArray<SuperThreadPendingLaunch> = [];
  const groups = new Map<ThreadId, ThreadGroup | null>();
  const shellOf = (threadId: ThreadId) =>
    shells.find((shell) => shell.id === threadId) ??
    (threadId === caller ? callerShell(caller) : null);
  const dependencies = Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadRecords: (threadId) =>
        Effect.sync(
          () =>
            ({ thread: { id: threadId, superThread: { members: [], pendingLaunches } } }) as never,
        ),
      getThreadShell: (threadId) =>
        Effect.suspend(() => {
          if (readsFail) return Effect.fail({ _tag: "ReadFailed" } as never);
          const shell = shellOf(threadId);
          return Effect.succeed(
            shell === null || !groups.has(threadId)
              ? shell
              : { ...shell, group: groups.get(threadId) },
          );
        }),
      dispatch: (command) =>
        Effect.sync(() => {
          if (command.type === "thread.group.set") groups.set(command.threadId, command.group);
          if (command.type === "super_thread.launch.pending") pendingLaunches = [command.launch];
          if (command.type === "super_thread.launch.end") pendingLaunches = [];
          steps.push({ kind: "dispatch", command });
          return { sequence: 1, storedEvents: [] } as never;
        }),
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      checkWorktreeBase: () => Effect.void,
      launch: (launch) => {
        steps.push({
          kind: "launch",
          threadId: launch.threadId,
          ...(launch.group === undefined ? {} : { group: launch.group }),
        });
        return Effect.succeed({
          threadId: launch.threadId,
          projection: {
            thread: {
              id: launch.threadId,
              projectId,
              title: launch.title,
              modelSelection: launch.modelSelection,
            },
            runs: [],
          },
          resumed: false,
        } as unknown as ThreadLaunch.ThreadLaunchResult);
      },
    }),
    Layer.mock(Project.ProjectService)({
      getById: (id) =>
        Effect.succeedSome({ id, workspaceRoot: "/projects/super" } as unknown as ProjectRecord),
    }),
    Layer.mock(PeerForwarding.PeerForwarding)({
      call: (_scope, _tool, environmentId, params) => {
        const input = params as {
          readonly clientRequestId?: string;
          readonly action?: string;
          readonly threadId?: ThreadId;
          readonly group?: ThreadGroup;
        };
        if (input.action === "group") {
          steps.push({
            kind: "join",
            environmentId,
            threadId: input.threadId!,
            groupId: input.group!.id,
          });
          return link.answer === "drops-join"
            ? Effect.fail(
                new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: "The linked environment stopped answering.",
                }),
              )
            : Effect.succeed({} as never);
        }
        steps.push({
          kind: "forward",
          environmentId,
          clientRequestId: input.clientRequestId,
        });
        if (link.answer === "refuses")
          return Effect.fail(
            new OrchestratorMcpFailure({ code: "invalid_request", message: "Refused there." }),
          );
        if (link.answer === "drops-reply")
          return Effect.fail(
            new OrchestratorMcpFailure({ code: "orchestration_error", message: "Reply lost." }),
          );
        readsFail = link.readsFailOnceAnswered;
        return Effect.succeed({
          threadId: remoteThreadId,
          projectId,
          modelSelection: { instanceId: codex, model: "gpt-5" },
          runId: null,
          status: null,
        } as never);
      },
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    ServerSettings.layerTest(),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/projects" }),
    DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
  ).pipe(
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-super-thread-mcp-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const handlers = Layer.mergeAll(
    McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer),
    McpToolAccess.HandlersLayer.layer(SuperThreadHandlers.layer),
  ).pipe(Layer.provideMerge(dependencies));
  const launch = (params: {
    readonly clientRequestId?: string;
    readonly environmentId?: EnvironmentId;
  }) =>
    Effect.flatMap(ProjectToolkit, (toolkit) =>
      toolkit
        .handle("t3_thread_launch", { title: "Child", projectId, message: "Go", ...params })
        .pipe(Stream.unwrap, Stream.runCollect),
    ).pipe(Effect.provide(handlers));
  const updateMap = (update: SuperThreadMapUpdate) =>
    Effect.flatMap(SuperThreadToolkit, (toolkit) =>
      toolkit
        .handle("super_thread_map_update", update as Parameters<typeof toolkit.handle>[1])
        .pipe(Stream.unwrap, Stream.runCollect),
    ).pipe(Effect.provide(handlers));
  return { steps, link, launch, updateMap };
};

const dispatchedOf = (type: string, threadId: ThreadId) => ({
  kind: "dispatch",
  command: expect.objectContaining({ type, threadId }),
});

it.effect("a super thread launches a thread here in its group, rejoining it first", () =>
  Effect.gen(function* () {
    const { steps, launch } = toolHarness(superThreadId);
    yield* launch({ clientRequestId: "child-1" });
    const childId = steps.flatMap((step) => (step.kind === "launch" ? [step.threadId!] : []))[0]!;
    // Created in the group, it is a member from its first write and never alerts the user itself.
    expect(steps).toEqual([
      {
        kind: "dispatch",
        command: expect.objectContaining({
          type: "thread.group.set",
          threadId: superThreadId,
          group: expect.objectContaining({ id: superGroup.id }),
          expectedGroup: null,
        }),
      },
      { kind: "launch", threadId: childId, group: expect.objectContaining({ id: superGroup.id }) },
    ]);
  }),
);

const launchKey = (clientRequestId: unknown) => ({
  environmentId: box,
  requestNamespace: `provider:${superThreadId}`,
  clientRequestId,
});

it.effect(
  "a super thread writes a linked launch down before forwarding it, joins the thread to its group there, then ends it",
  () =>
    Effect.gen(function* () {
      const { steps, launch } = toolHarness(superThreadId);
      yield* launch({ environmentId: box, clientRequestId: "child-1" });
      expect(steps).toEqual([
        {
          kind: "dispatch",
          command: expect.objectContaining({
            type: "thread.group.set",
            threadId: superThreadId,
            group: expect.objectContaining({ id: superGroup.id }),
          }),
        },
        {
          kind: "dispatch",
          command: expect.objectContaining({
            type: "super_thread.launch.pending",
            threadId: superThreadId,
            launch: {
              ...launchKey("child-1"),
              input: expect.objectContaining({ title: "Child", clientRequestId: "child-1" }),
            },
          }),
        },
        { kind: "forward", environmentId: box, clientRequestId: "child-1" },
        { kind: "join", environmentId: box, threadId: remoteThreadId, groupId: superGroup.id },
        {
          kind: "dispatch",
          command: expect.objectContaining({
            type: "super_thread.launch.end",
            launch: launchKey("child-1"),
          }),
        },
      ]);

      // With Thread groups on here, the super thread rejoins its group before the launch is
      // grouped beside it, so that grouping neither makes it another group nor undoes it.
      const grouped = toolHarness(superThreadId, "answers", {
        ...scopeOf(superThreadId),
        threadGroups: true,
      });
      yield* grouped.launch({ environmentId: box, clientRequestId: "child-1" });
      const coordinatorGroups = grouped.steps.flatMap((step) =>
        step.kind === "dispatch" &&
        step.command.type === "thread.group.set" &&
        step.command.threadId === superThreadId
          ? [step.command.group?.id ?? null]
          : [],
      );
      expect(new Set(coordinatorGroups)).toEqual(new Set([superGroup.id]));
      expect(grouped.steps.flatMap((step) => (step.kind === "join" ? [step.groupId] : []))).toEqual(
        [superGroup.id, superGroup.id],
      );

      // A join the link drops keeps the launch pending, for a replay to finish.
      const dropped = toolHarness(superThreadId, "drops-join");
      yield* dropped.launch({ environmentId: box, clientRequestId: "child-1" });
      expect(
        dropped.steps.map((step) => (step.kind === "dispatch" ? step.command.type : step.kind)),
      ).toEqual(["thread.group.set", "super_thread.launch.pending", "forward", "join"]);
    }),
);

it.effect(
  "a linked launch refused outright ends, and one whose reply was lost stays pending through a refusal",
  () =>
    Effect.gen(function* () {
      const kinds = (steps: ReadonlyArray<Step>) =>
        steps.map((step) => (step.kind === "dispatch" ? step.command.type : step.kind));
      const linked = { environmentId: box, clientRequestId: "child-1" };

      // Nothing was made there, so a restart must not send the launch again; a retry starts over.
      const refused = toolHarness(superThreadId, "refuses");
      yield* refused.launch(linked).pipe(Effect.exit);
      refused.link.answer = "answers";
      yield* refused.launch(linked);
      expect(kinds(refused.steps)).toEqual([
        "thread.group.set",
        "super_thread.launch.pending",
        "forward",
        "super_thread.launch.end",
        "super_thread.launch.pending",
        "forward",
        "join",
        "super_thread.launch.end",
      ]);

      // The first call may have made the thread, which a refusal of the retry says nothing about.
      const lost = toolHarness(superThreadId, "drops-reply");
      yield* lost.launch(linked).pipe(Effect.exit);
      lost.link.answer = "refuses";
      yield* lost.launch(linked).pipe(Effect.exit);
      expect(kinds(lost.steps)).toEqual([
        "thread.group.set",
        "super_thread.launch.pending",
        "forward",
        "forward",
      ]);

      // The thread runs there, so an error here must not have the agent launch it twice.
      const unread = toolHarness(superThreadId);
      unread.link.readsFailOnceAnswered = true;
      expect(JSON.stringify(yield* unread.launch(linked))).toContain(remoteThreadId);
      expect(kinds(unread.steps)).toEqual([
        "thread.group.set",
        "super_thread.launch.pending",
        "forward",
      ]);

      // Without a key, the linked environment would make a new thread on every replay.
      const keyless = toolHarness(superThreadId);
      const keylessRefusal = yield* keyless.launch({ environmentId: box }).pipe(Effect.exit);
      expect(JSON.stringify(keylessRefusal)).toContain("needs a clientRequestId");
      expect(keyless.steps).toEqual([]);
    }),
);

it.effect("an ordinary thread's launches, here or linked, join no group", () =>
  Effect.gen(function* () {
    const { steps, launch } = toolHarness(ordinaryThreadId);
    yield* launch({});
    yield* launch({ environmentId: box });
    expect(steps).toEqual([
      { kind: "launch", threadId: expect.any(String) },
      expect.objectContaining({ kind: "forward" }),
    ]);
  }),
);

it.effect(
  "a member's launches and its subthreads' join the super thread's group, not the member's",
  () =>
    Effect.gen(function* () {
      const memberId = ThreadId.make("thread:member");
      const subthreadId = ThreadId.make("thread:member-subthread");
      const nestedId = ThreadId.make("thread:member-subthread-nested");
      const superSubthreadId = ThreadId.make("thread:super-subthread");
      const subagentOf = (id: ThreadId, parent: ThreadId): OrchestrationV2ThreadShell => ({
        ...callerShell(id),
        lineage: {
          rootThreadId: superThreadId,
          parentThreadId: parent,
          relationshipToParent: "subagent",
        },
      });
      const shells = [
        { ...callerShell(superThreadId), group: superGroup },
        { ...callerShell(memberId), group: superGroup },
        subagentOf(subthreadId, memberId),
        subagentOf(nestedId, subthreadId),
        subagentOf(superSubthreadId, superThreadId),
      ];
      for (const caller of [memberId, nestedId, superSubthreadId]) {
        const { steps, launch } = toolHarness(caller, "answers", scopeOf(caller), shells);
        yield* launch({});
        expect(steps).toEqual([
          { kind: "launch", threadId: expect.any(String), group: superGroup },
        ]);
      }

      const linked = toolHarness(nestedId, "answers", scopeOf(nestedId), shells);
      yield* linked.launch({ environmentId: box, clientRequestId: "child-1" });
      expect(linked.steps).toEqual([
        dispatchedOf("super_thread.launch.pending", superThreadId),
        expect.objectContaining({ kind: "forward" }),
        { kind: "join", environmentId: box, threadId: remoteThreadId, groupId: superGroup.id },
        dispatchedOf("super_thread.launch.end", superThreadId),
      ]);

      // Only the super thread's own linked launch must carry a key; a member's still joins.
      const keyless = toolHarness(nestedId, "answers", scopeOf(nestedId), shells);
      yield* keyless.launch({ environmentId: box });
      expect(keyless.steps).toEqual([
        expect.objectContaining({ kind: "forward" }),
        { kind: "join", environmentId: box, threadId: remoteThreadId, groupId: superGroup.id },
      ]);

      // A member's launch puts a super thread a person moved out back in its group too.
      const movedOut = [callerShell(superThreadId), ...shells.slice(1)];
      const rejoining = toolHarness(memberId, "answers", scopeOf(memberId), movedOut);
      yield* rejoining.launch({});
      expect(rejoining.steps).toEqual([
        {
          kind: "dispatch",
          command: expect.objectContaining({
            type: "thread.group.set",
            threadId: superThreadId,
            group: expect.objectContaining({ id: superGroup.id }),
          }),
        },
        {
          kind: "launch",
          threadId: expect.any(String),
          group: expect.objectContaining({ id: superGroup.id }),
        },
      ]);
    }),
);

it.effect("only a super thread updates its task map, linking only threads of its group", () =>
  Effect.gen(function* () {
    const plan = {
      reason: "Plan",
      upsertNodes: [{ id: "api", title: "Ship the API", status: "active" as const }],
    };
    const ordinary = toolHarness(ordinaryThreadId);
    expect(JSON.stringify(yield* ordinary.updateMap(plan))).toContain("capability_denied");
    expect(ordinary.steps).toEqual([]);

    const coordinator = toolHarness(superThreadId);
    const stranger = yield* coordinator.updateMap({
      reason: "Link",
      upsertNodes: [
        {
          id: "api",
          title: "Ship the API",
          status: "active",
          threads: [{ environmentId: here, threadId: ordinaryThreadId }],
        },
      ],
    });
    expect(JSON.stringify(stranger)).toContain("not in this super thread's group");
    yield* coordinator.updateMap(plan);
    expect(coordinator.steps).toEqual([
      {
        kind: "dispatch",
        command: expect.objectContaining({
          type: "super_thread.map.update",
          threadId: superThreadId,
          update: plan,
        }),
      },
    ]);
  }),
);

const superProjection = {
  thread: {
    id: superThreadId,
    projectId,
    title: "Coordinator",
    createdBy: "user",
    creationSource: "web",
    modelSelection: { instanceId: codex, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    deletedAt: null,
    lineage: { rootThreadId: superThreadId, parentThreadId: null, relationshipToParent: null },
    superThread: {},
  },
  runs: [
    {
      id: RunId.make("run:super"),
      ordinal: 1,
      status: "running",
      rootNodeId: NodeId.make("node:super-root"),
      providerInstanceId: codex,
      modelSelection: { instanceId: codex, model: "gpt-5.4" },
    },
  ],
  contextTransfers: [],
  subagents: [],
  messages: [],
} as unknown as OrchestrationV2ThreadProjection;

const serviceHarness = () => {
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const layer = OrchestratorMcpService.layer.pipe(
    Layer.provide(Layer.mock(ThreadLaunch.ThreadLaunchService)({})),
    Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-super-thread-service-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          hasReceipt: () => Effect.succeed(false),
          assertProviderInstanceEnabled: () => Effect.void,
          getThreadRecords: (threadId) =>
            Effect.succeed(
              threadId === superThreadId
                ? superProjection
                : ({
                    thread: {
                      id: threadId,
                      title: "Child",
                      modelSelection: { instanceId: codex, model: "gpt-5.4" },
                    },
                    runs: [],
                  } as unknown as OrchestrationV2ThreadProjection),
            ),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([
            {
              instanceId: codex,
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              installed: true,
              version: "test",
              status: "ready",
              auth: { status: "authenticated" },
              checkedAt: "2026-11-15T00:00:00.000Z",
              models: [{ slug: "gpt-5.4", name: "gpt-5.4", isCustom: false, capabilities: null }],
              slashCommands: [],
              skills: [],
            },
          ]),
        }),
        Layer.succeed(
          ProviderAdapterRegistry.ProviderAdapterRegistryV2,
          ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
            list: () => Effect.succeed([codex]),
            get: (instanceId) =>
              Effect.succeed({
                instanceId,
              } as unknown as ProviderAdapter.ProviderAdapter["Service"]),
          }),
        ),
        Layer.mock(Project.ProjectService)({
          getById: (id) =>
            Effect.succeedSome({
              id,
              workspaceRoot: "/projects/super",
            } as unknown as ProjectRecord),
        }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      ),
    ),
  );
  return { dispatched, layer };
};

it.effect(
  "create_threads creates each thread in the super thread's group, and delegate_task none",
  () =>
    Effect.gen(function* () {
      const { dispatched, layer } = serviceHarness();
      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        yield* service.createThreads(scopeOf(superThreadId), {
          threads: [{ prompt: "First" }, { prompt: "Second" }],
          clientRequestId: "create-two",
        });
        expect(
          dispatched.flatMap((command) =>
            command.type === "thread.create" ? [command.group?.id] : [],
          ),
        ).toEqual([superGroup.id, superGroup.id]);

        dispatched.length = 0;
        yield* service
          .delegateTask(scopeOf(superThreadId), {
            task: "Review the diff.",
            mode: "async",
            clientRequestId: "review",
          })
          .pipe(Effect.exit);
        const types = dispatched.map((command) => command.type);
        expect(types).toContain("delegated_task.request");
        expect(types).not.toContain("thread.group.set");
        expect(JSON.stringify(dispatched)).not.toContain(superGroup.id);
      }).pipe(Effect.provide(layer));
    }),
);

import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Checkpoint,
  OrchestrationV2Command,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import type * as Tool from "effect/ai/Tool";

import { SessionCallbacks } from "./callbacks.ts";
import { BridgeError, Environments, type T3Environment } from "./environment.ts";
import { BridgeToolkit, BridgeToolkitHandlersLive } from "./tools.ts";

/** One paired server whose calls a test has not stubbed die loudly. */
export function fakeEnvironment(overrides: Partial<T3Environment> = {}): T3Environment {
  return {
    id: "home",
    name: "Home",
    expiresAt: "2026-10-28T12:00:00.000Z",
    shell: Effect.die("unused shell"),
    thread: () => Effect.die("unused thread"),
    boundedThread: () => Effect.die("unused boundedThread"),
    historyPage: () => Effect.die("unused historyPage"),
    archivedShell: Effect.die("unused archivedShell"),
    searchThreads: () => Effect.die("unused searchThreads"),
    ensureScratchProject: Effect.die("unused ensureScratchProject"),
    serverConfig: Effect.die("unused serverConfig"),
    dispatch: () => Effect.die("unused dispatch"),
    launchThread: () => Effect.die("unused launchThread"),
    waitForThread: () => Effect.die("unused waitForThread"),
    createRef: () => Effect.die("unused createRef"),
    switchRef: () => Effect.die("unused switchRef"),
    listRefs: () => Effect.die("unused listRefs"),
    readVcs: () => Effect.die("unused readVcs"),
    createProject: () => Effect.die("unused createProject"),
    cloneProject: () => Effect.die("unused cloneProject"),
    usageSummary: () => Effect.die("unused usageSummary"),
    ...overrides,
  };
}

/**
 * A server holding one thread. Each read returns the current projection;
 * `react` plays the server's part for a dispatched command by returning the
 * projections later reads see (the last one repeats).
 */
export function threadServer(
  initial: OrchestrationV2ThreadProjection | ReadonlyArray<OrchestrationV2ThreadProjection>,
  react: (
    command: OrchestrationV2Command,
    current: OrchestrationV2ThreadProjection,
  ) => ReadonlyArray<OrchestrationV2ThreadProjection> | void = () => undefined,
  overrides: Partial<T3Environment> = {},
) {
  let reads = Array.isArray(initial) ? [...initial] : [initial as OrchestrationV2ThreadProjection];
  const sent: Array<OrchestrationV2Command> = [];
  const current = () => (reads.length > 1 ? reads.shift()! : reads[0]!);
  const environment = fakeEnvironment({
    thread: (id) =>
      id === reads[0]!.thread.id
        ? Effect.sync(current)
        : Effect.fail(new BridgeError({ message: `Session ${id} was not found.` })),
    dispatch: (command) =>
      Effect.sync(() => {
        sent.push(command);
        const next = react(command, reads[0]!);
        if (next !== undefined) reads = [...next];
        return { sequence: sent.length };
      }),
    ...overrides,
  });
  return { environment, sent, layer: bridgeLayer(environment) };
}

/** No callbacks armed; a test that sets one provides the real service. */
const noCallbacks = Layer.succeed(
  SessionCallbacks,
  SessionCallbacks.of({
    set: Effect.fn("SessionCallbacks.set")(function* () {
      return yield* Effect.die("unused set_session_callback");
    }),
    armed: Effect.fn("SessionCallbacks.armed")(function* () {
      return yield* Effect.succeed(null);
    }),
  }),
);

export function bridgeLayer(
  servers: T3Environment | ReadonlyArray<T3Environment>,
  callbacks: Layer.Layer<SessionCallbacks> = noCallbacks,
) {
  const environments = [servers].flat();
  return BridgeToolkitHandlersLive.pipe(
    Layer.provide(callbacks),
    Layer.provide(
      Layer.succeed(
        Environments,
        Environments.of({
          enabled: Effect.succeed(environments),
          get: Effect.fn("Environments.get")(function* (id) {
            const environment = environments.find((candidate) => candidate.id === id);
            if (environment === undefined)
              return yield* new BridgeError({ message: `Unknown server_id "${id}".` });
            return environment;
          }),
        }),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
}

/** McpServer sends a tool's encoded result as structured content, which must be JSON. */
const decodeCallToolResult = Schema.decodeUnknownEffect(McpSchema.CallToolResult);

/** A client sends JSON, which has no undefined: an undefined field arrives omitted. */
const encodeToolParameters = Record.map(BridgeToolkit.tools, (tool) =>
  Schema.encodeUnknownEffect(Schema.toCodecJson(tool.parametersSchema)),
);

/** Calls one tool the way an MCP client does; a tool failure fails the effect. */
export const callTool = Effect.fnUntraced(function* <Name extends keyof typeof BridgeToolkit.tools>(
  name: Name,
  input: Tool.ParametersEncoded<(typeof BridgeToolkit.tools)[Name]>,
) {
  const toolkit = yield* BridgeToolkit;
  const params = yield* encodeToolParameters[name](input).pipe(Effect.orDie);
  const results = yield* toolkit.handle(name, params).pipe(Effect.flatMap(Stream.runCollect));
  const { result, encodedResult } = results[0]!;
  yield* decodeCallToolResult({
    content: [],
    structuredContent: encodedResult,
  }).pipe(Effect.orDie);
  return result as Tool.Success<(typeof BridgeToolkit.tools)[Name]>;
});

/** Test fixtures: a thread one run into fixing a flaky test, running on Codex. */
export const at = (second: number) => `2026-09-28T12:00:${String(second).padStart(2, "0")}.000Z`;
export const utc = (second: number) => DateTime.makeUnsafe(at(second));
export const NOW = at(30);

/** A Linux server offering Codex with one model. */
export const serverConfig: ServerConfig = {
  environment: {
    environmentId: EnvironmentId.make("home"),
    label: "Home",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "test",
    capabilities: { repositoryIdentity: true, connectionProbe: true, projectCloneTracking: true },
  },
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: ["bearer-access-token"],
    sessionCookieName: "t3_session",
  },
  cwd: "/srv",
  keybindingsConfigPath: "/srv/keybindings.json",
  keybindings: [],
  issues: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/srv/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
    otlpLogsEnabled: false,
  },
  settings: DEFAULT_SERVER_SETTINGS,
  providers: [
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: at(0),
      models: [
        { slug: "gpt-5.5", name: "GPT-5.5", isCustom: false, capabilities: null, isDefault: true },
      ],
      slashCommands: [],
      skills: [],
    },
  ],
};
export const threadId = ThreadId.make("thread-1");
export const runId = RunId.make("run-1");
const rootNodeId = NodeId.make("node-root-1");

export function appThread(
  overrides: Partial<OrchestrationV2AppThread> = {},
): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: ProjectId.make("project-1"),
    title: "Fix the flaky test",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: utc(1),
    updatedAt: utc(10),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

export const projectShell = (
  id: string,
  overrides: Partial<OrchestrationProjectShell> = {},
): OrchestrationProjectShell => ({
  id: ProjectId.make(id),
  title: id,
  workspaceRoot: `/srv/${id}`,
  defaultModelSelection: null,
  scripts: [],
  createdAt: at(0),
  updatedAt: at(0),
  ...overrides,
});

/** A thread whose one run completed. */
export function threadShell(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    ...appThread({ id: ThreadId.make(id) }),
    latestRunId: RunId.make(`${id}-run`),
    latestRunRequestedAt: utc(1),
    latestRunStartedAt: utc(2),
    latestRunCompletedAt: utc(5),
    activeRunId: null,
    status: "completed",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: utc(1),
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    itemCount: 2,
    visibleItemCount: 2,
    updatedAt: utc(5),
    ...overrides,
  };
}

export const shellSnapshot = (
  projects: ReadonlyArray<OrchestrationProjectShell>,
  threads: ReadonlyArray<OrchestrationV2ThreadShell> = [],
): OrchestrationV2ShellSnapshot => ({
  schemaVersion: 1,
  snapshotSequence: 1,
  projects: [...projects],
  threads: [...threads],
  archivedThreads: [],
});

export function run(overrides: Partial<OrchestrationV2Run> = {}): OrchestrationV2Run {
  return {
    id: runId,
    threadId,
    ordinal: 1,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
    providerThreadId: null,
    userMessageId: MessageId.make("user-1"),
    rootNodeId,
    activeAttemptId: null,
    status: "running",
    requestedAt: utc(1),
    startedAt: utc(2),
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
    ...overrides,
  };
}

export function message(
  id: string,
  text: string,
  second: number,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage {
  return {
    createdBy: "user",
    creationSource: "web",
    id: MessageId.make(id),
    threadId,
    runId,
    nodeId: null,
    role: "user",
    text,
    attachments: [],
    streaming: false,
    createdAt: utc(second),
    updatedAt: utc(second),
    ...overrides,
  };
}

type ItemOf<Type extends OrchestrationV2TurnItem["type"]> = Extract<
  OrchestrationV2TurnItem,
  { type: Type }
>;

function base(id: string, second: number, ordinal = second) {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: rootNodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: utc(second),
    completedAt: utc(second),
    updatedAt: utc(second),
  };
}

export const userMessage = (id: string, text: string, second: number): ItemOf<"user_message"> => ({
  ...base(id, second),
  createdBy: "user",
  creationSource: "web",
  type: "user_message",
  messageId: MessageId.make(id),
  inputIntent: "turn_start",
  text,
  attachments: [],
});

export const assistantMessage = (
  id: string,
  text: string,
  second: number,
  overrides: Partial<ItemOf<"assistant_message">> = {},
): ItemOf<"assistant_message"> => ({
  ...base(id, second),
  type: "assistant_message",
  messageId: MessageId.make(id),
  text,
  streaming: false,
  ...overrides,
});

export const command = (
  id: string,
  input: string,
  second: number,
  overrides: Partial<ItemOf<"command_execution">> = {},
): ItemOf<"command_execution"> => ({
  ...base(id, second),
  type: "command_execution",
  input,
  ...overrides,
});

export const approvalItem = (
  requestId: string,
  second: number,
  overrides: Partial<ItemOf<"approval_request">> = {},
): ItemOf<"approval_request"> => ({
  ...base(`approval-${requestId}`, second),
  status: "waiting",
  completedAt: null,
  type: "approval_request",
  requestId: RuntimeRequestId.make(requestId),
  requestKind: "command",
  ...overrides,
});

export const questionItem = (
  requestId: string,
  second: number,
  questions: ItemOf<"user_input_request">["questions"],
  overrides: Partial<ItemOf<"user_input_request">> = {},
): ItemOf<"user_input_request"> => ({
  ...base(`question-${requestId}`, second),
  status: "waiting",
  completedAt: null,
  type: "user_input_request",
  requestId: RuntimeRequestId.make(requestId),
  questions,
  ...overrides,
});

export const runtimeRequest = (
  id: string,
  kind: OrchestrationV2RuntimeRequest["kind"],
  overrides: Partial<OrchestrationV2RuntimeRequest> = {},
): OrchestrationV2RuntimeRequest => ({
  id: RuntimeRequestId.make(id),
  nodeId: rootNodeId,
  providerTurnId: null,
  nativeRequestRef: null,
  kind,
  status: "pending",
  responseCapability: { type: "message" },
  createdAt: utc(3),
  resolvedAt: null,
  ...overrides,
});

export const checkpoint = (
  files: OrchestrationV2Checkpoint["files"],
  overrides: Partial<OrchestrationV2Checkpoint> = {},
): OrchestrationV2Checkpoint => ({
  id: CheckpointId.make("checkpoint-1"),
  threadId,
  scopeId: CheckpointScopeId.make("scope-1"),
  runId,
  nodeId: rootNodeId,
  parentCheckpointId: null,
  ordinalWithinScope: 1,
  appRunOrdinal: 1,
  ref: CheckpointRef.make("refs/t3/checkpoint-1"),
  status: "ready",
  files,
  capturedAt: utc(20),
  ...overrides,
});

/** The projection a server returns, with `items` as the local timeline in order. */
export function projection(
  overrides: Partial<OrchestrationV2ThreadProjection> & {
    readonly items?: ReadonlyArray<OrchestrationV2TurnItem>;
  } = {},
): OrchestrationV2ThreadProjection {
  const { items = [userMessage("user-1", "Fix the flaky test", 1)], ...rest } = overrides;
  return {
    thread: appThread(),
    runs: [run()],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [message("user-1", "Fix the flaky test", 1)],
    plans: [],
    turnItems: [...items],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: items.map((item, position) => ({
      position,
      visibility: "local",
      sourceThreadId: item.threadId,
      sourceItemId: item.id,
      item,
    })),
    updatedAt: utc(10),
    ...rest,
  };
}

/** The same thread after its run completed with a reply. */
export const completed = projection({
  runs: [run({ status: "completed", completedAt: utc(20) })],
  items: [
    userMessage("user-1", "Fix the flaky test", 1),
    assistantMessage("reply", "Fixed the retry loop", 20),
  ],
});

// oxlint-disable effecttsgo/node-builtin-import -- randomUUID only makes a launch's command ids unique; nothing replays them
import * as NodeCrypto from "node:crypto";

import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread, ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type {
  SuperThreadInternalCommand,
  SuperThreadLaunchKey,
  SuperThreadPendingLaunch,
} from "@t3tools/contracts/superThread";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import { OrchestratorCommandPreviouslyRejectedError } from "../orchestration-v2/Orchestrator.ts";
import type * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import { FollowRetrySchedule } from "../peer/RemoteDelegation.ts";
import { forkParked } from "../serverActivation.ts";
import { recordFollowedRun, superThreadGroup } from "./superThreadGroup.ts";

type Dispatch<E> = (command: SuperThreadInternalCommand) => Effect.Effect<unknown, E>;

/** New each time: a launch that was refused and ended is pending again when the agent retries its key. */
const launchCommandId = (kind: string, superThreadId: ThreadId) =>
  CommandId.make(`super-thread:launch-${kind}:${superThreadId}:${NodeCrypto.randomUUID()}`);

/**
 * A linked environment picks the thread id, so a super thread writes the launch down before it
 * goes, and ends it once the thread is in its group there or its first call was refused. A call
 * whose answer is lost leaves it pending, since the thread may exist there anyway: the agent's
 * retry or a replay settles it.
 */
export const recordPendingLaunch = <E>(
  dispatch: Dispatch<E>,
  superThreadId: ThreadId,
  launch: SuperThreadPendingLaunch,
) =>
  dispatch({
    type: "super_thread.launch.pending",
    commandId: launchCommandId("pending", superThreadId),
    threadId: superThreadId,
    launch,
  });

export const endPendingLaunch = <E>(
  dispatch: Dispatch<E>,
  superThreadId: ThreadId,
  launch: SuperThreadLaunchKey,
) =>
  dispatch({
    type: "super_thread.launch.end",
    commandId: launchCommandId("end", superThreadId),
    threadId: superThreadId,
    launch,
  });

/**
 * An unreachable link and a failure there that can pass both answer orchestration_error; any other
 * answer is final. A launch that failed there while it ran is refused by `rejectedLaunch` next time.
 */
export const mayPass = (error: OrchestratorMcpFailure) => error.code === "orchestration_error";

const isPreviouslyRejected = Schema.is(OrchestratorCommandPreviouslyRejectedError);

/** A launch whose key already stands for a rejected one: every retry gets the same answer. */
export const rejectedLaunch = (error: ThreadLaunch.ThreadLaunchError) =>
  isPreviouslyRejected(error.cause)
    ? new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `The first launch with this clientRequestId was refused: ${Array.from(error.cause.detail).slice(0, 1000).join("")} Use a new clientRequestId to try again.`,
      })
    : undefined;

/**
 * Puts a thread a linked environment just made in the super thread's group there. That machine
 * refuses while its Thread groups is off and for a thread already in a group, and an older one
 * has no such tool: each leaves the thread where it is, which is final.
 */
export const joinLinkedGroup = (
  forwarding: PeerForwarding.PeerForwarding["Service"],
  scope: McpInvocationContext.McpInvocationScope,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  group: ThreadGroup,
) =>
  forwarding
    .call(scope, ThreadToolkit.tools.t3_thread_group, environmentId, {
      threadId,
      action: "group",
      group,
    })
    .pipe(
      Effect.as("joined" as const),
      Effect.catchIf(
        (error) => !mayPass(error),
        () => Effect.succeed("left" as const),
      ),
    );

const LaunchTool = ProjectToolkit.tools.t3_thread_launch;

/**
 * Sends a pending launch again, as the super thread under the request namespace it went out with:
 * the linked environment scopes the key by this environment's peer session, which a restart
 * keeps, so it answers with the thread it already made or makes it now. Then it joins that thread
 * to the group there and follows its run.
 */
export class SuperThreadLaunchReplay extends Context.Service<
  SuperThreadLaunchReplay,
  {
    /** Replays in the background until the link answers; one fiber per launch at a time. */
    readonly replay: (
      superThread: OrchestrationV2AppThread,
      launch: SuperThreadPendingLaunch,
    ) => Effect.Effect<Fiber.Fiber<void>>;
  }
>()("t3/superThread/superThreadLaunches/SuperThreadLaunchReplay") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const retry = yield* FollowRetrySchedule;
  const replays = yield* Scope.Scope;
  const running = new Map<string, Fiber.Fiber<void>>();

  const replayOne = (superThread: OrchestrationV2AppThread, launch: SuperThreadPendingLaunch) => {
    const scope: McpInvocationContext.McpThreadInvocationScope = {
      environmentId: hereId,
      requestNamespace: launch.requestNamespace,
      thread: {
        threadId: superThread.id,
        providerSessionId: launch.requestNamespace,
        providerInstanceId: superThread.providerInstanceId,
        superThread: true,
      },
      client: undefined,
      capabilities: new Set(["orchestration"]),
      issuedAt: 0,
    };
    const params = { ...launch.input, environmentId: launch.environmentId } as never;
    const group = superThreadGroup(superThread);
    const joined = Effect.gen(function* () {
      const launched = yield* forwarding.call(scope, LaunchTool, launch.environmentId, params);
      if (group !== undefined) {
        yield* joinLinkedGroup(forwarding, scope, launch.environmentId, launched.threadId, group);
      }
      return launched;
    });
    return joined.pipe(
      Effect.retry({ schedule: retry, while: mayPass }),
      Effect.matchEffect({
        // The pending launch ends last: until then a restart can still find the run to follow.
        onSuccess: (launched) =>
          (launched.runId === null
            ? Effect.void
            : recordFollowedRun(threads, superThread.id, {
                environmentId: launch.environmentId,
                threadId: launched.threadId,
                runId: launched.runId,
              })
          ).pipe(Effect.andThen(endPendingLaunch(threads.dispatch, superThread.id, launch))),
        onFailure: (error) =>
          Effect.logWarning("The linked environment refused a replayed launch.", {
            cause: error,
          }).pipe(Effect.andThen(endPendingLaunch(threads.dispatch, superThread.id, launch))),
      }),
      Effect.ignoreCause({ log: true }),
    );
  };

  const replay: SuperThreadLaunchReplay["Service"]["replay"] = (superThread, launch) =>
    Effect.suspend(() => {
      const key = [
        superThread.id,
        launch.environmentId,
        launch.requestNamespace,
        launch.clientRequestId,
      ]
        .map(encodeURIComponent)
        .join(":");
      const current = running.get(key);
      if (current !== undefined) return Effect.succeed(current);
      return replayOne(superThread, launch).pipe(
        Effect.ensuring(Effect.sync(() => running.delete(key))),
        Effect.forkIn(replays, { startImmediately: false }),
        Effect.tap((fiber) => Effect.sync(() => running.set(key, fiber))),
      );
    });

  return SuperThreadLaunchReplay.of({ replay });
});

export const layer = Layer.effect(SuperThreadLaunchReplay, make);

/** Replays every launch a restart left pending. */
export const replayPendingLaunches = Effect.fn("SuperThread.replayPendingLaunches")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const replays = yield* SuperThreadLaunchReplay;
  const rows = yield* sql<{ readonly thread_id: ThreadId }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE json_extract(payload_json, '$.superThread.pendingLaunches') IS NOT NULL
  `;
  yield* Effect.forEach(
    rows,
    ({ thread_id }) =>
      threads.getThreadRecords(thread_id, []).pipe(
        Effect.flatMap(({ thread }) =>
          thread.deletedAt !== null
            ? Effect.void
            : Effect.forEach(thread.superThread?.pendingLaunches ?? [], (launch) =>
                replays.replay(thread, launch),
              ).pipe(Effect.flatMap(Fiber.joinAll)),
        ),
        Effect.ignoreCause({ log: true }),
      ),
    // One super thread's unreachable link must not hold back another's replays.
    { discard: true, concurrency: "unbounded" },
  );
});

export const layerReplay = Layer.effectDiscard(
  forkParked(replayPendingLaunches().pipe(Effect.ignoreCause({ log: true }))),
).pipe(Layer.provideMerge(layer));

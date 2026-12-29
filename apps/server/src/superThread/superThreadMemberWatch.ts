import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderRequestKind } from "@t3tools/contracts/providerPolicy";
import type {
  SuperThreadFollowedRun,
  SuperThreadMemberOutcome,
  SuperThreadMemberRun,
} from "@t3tools/contracts/superThread";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { MAX_WAIT_TIMEOUT_MS } from "../mcp/threadAccess.ts";
import {
  ThreadWaitAnyTool,
  type ThreadWaitAnyResult,
} from "../mcp/toolkits/threadWaitAny/tools.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import { FollowRetrySchedule } from "../peer/RemoteDelegation.ts";
import { forkParked } from "../serverActivation.ts";
import { isCoordinator, memberSuperThread } from "./superThreadGroup.ts";
import { alarmDueAt, alarmRingCommandId, memberWakeCommandId } from "./superThreadWake.ts";

/** Requests a person answers; tool calls and auth refreshes are T3's own. */
const WAITS_FOR_PERSON = new Set<string>(["user_input", ...ProviderRequestKind.literals]);

const asksPerson = ({ ready }: ThreadWaitAnyResult) =>
  ready.some(({ status, request }) => status === "waiting" && WAITS_FOR_PERSON.has(request ?? ""));

/** How long a wait gives a linked member to repeat a request that is still pending. */
const STILL_ASKS_MS = 5_000;

/** How long the alarm waits to look again after a ring, which the command lock may have turned down. */
const ALARM_RECHECK = Duration.minutes(1);

/** Refusals no later wait can change: the link, the thread or the run is gone. */
const isFinal = (error: OrchestratorMcpFailure) =>
  error.code === "capability_denied" ||
  error.code === "thread_not_found" ||
  error.code === "run_not_found" ||
  error.code === "invalid_request";

/**
 * Wakes a super thread when one of its members finishes a run, fails, or starts waiting for the
 * person, and when its alarm comes due. A member here is a thread in its group, read from this
 * server's events; a run the super thread started in a linked environment is followed there, as
 * RemoteDelegation follows a remote task.
 */
export class SuperThreadMemberWatch extends Context.Service<
  SuperThreadMemberWatch,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/superThread/superThreadMemberWatch") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const followRetry = yield* FollowRetrySchedule;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  // Followers live as long as this service, so shutting down stops them.
  const followers = yield* Scope.Scope;

  const following = new Map<string, { owner: ThreadId; fiber: Fiber.Fiber<void> }>();
  /** Each super thread's alarm timer, by the `setAt` of the alarm it serves. */
  const alarms = new Map<ThreadId, { readonly setAt: string; readonly fiber: Fiber.Fiber<void> }>();

  const wake = (
    superThreadId: ThreadId,
    run: SuperThreadMemberRun,
    outcome: SuperThreadMemberOutcome,
    title?: string,
    requestId?: string,
  ) =>
    engine
      .dispatch({
        type: "super_thread.member.wake",
        commandId: memberWakeCommandId(superThreadId, run, outcome, requestId),
        threadId: superThreadId,
        run,
        outcome,
        ...(title === undefined ? {} : { title }),
      })
      .pipe(Effect.asVoid);

  /** Wakes the super thread here whose group the member is in; one on another machine follows it. */
  const wakeSuperThread = Effect.fnUntraced(function* (
    memberId: ThreadId,
    runId: SuperThreadMemberRun["runId"],
    outcome: SuperThreadMemberOutcome,
    requestId?: string,
  ) {
    const member = yield* projections.getThread(memberId);
    const superThreadId = memberSuperThread(member);
    if (superThreadId === undefined) return;
    const superThread = yield* projections.findThread(superThreadId);
    if (superThread === null || superThread.deletedAt !== null || !isCoordinator(superThread)) {
      return;
    }
    yield* wake(
      superThreadId,
      { environmentId: hereId, threadId: memberId, runId },
      outcome,
      member.title,
      requestId,
    );
  });

  /** How this server reads a member's thread there: as its super thread, one namespace per group. */
  const followScope = (
    superThread: Pick<OrchestrationV2AppThread, "id" | "providerInstanceId">,
    run: SuperThreadMemberRun,
  ): McpInvocationContext.McpThreadInvocationScope => ({
    environmentId: hereId,
    requestNamespace: `super-thread:${superThread.id}`,
    thread: {
      threadId: superThread.id,
      providerSessionId: `super-thread-member:${run.threadId}`,
      providerInstanceId: superThread.providerInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
  });

  /**
   * Reports each time the followed member starts waiting for the person, and when it goes on: the
   * wait in `followRun` returns only once the run ends. An environment without the tool refuses, and
   * the run is then followed to its end alone. Never returns.
   */
  const followRequests = Effect.fn("SuperThreadMemberWatch.followRequests")(
    function* (
      superThread: Pick<OrchestrationV2AppThread, "id" | "providerInstanceId">,
      run: SuperThreadFollowedRun,
    ) {
      const look = (timeoutMs: number, cursor?: string) =>
        forwarding
          .call(followScope(superThread, run), ThreadWaitAnyTool, run.environmentId, {
            threads: [{ threadId: run.threadId }],
            timeoutMs,
            ...(cursor === undefined ? {} : { cursor }),
          })
          .pipe(Effect.retry({ schedule: followRetry, while: (error) => !isFinal(error) }));
      const report = (outcome: "waiting" | "resumed", key: string) =>
        wake(superThread.id, run, outcome, undefined, key).pipe(Effect.ignoreCause({ log: true }));
      let cursor: string | undefined;
      let waiting = run.waiting === true;
      while (true) {
        const seen: ThreadWaitAnyResult = yield* look(MAX_WAIT_TIMEOUT_MS, cursor);
        cursor = seen.cursor;
        if (asksPerson(seen)) {
          waiting = true;
          // The cursor names the request, so one still open after a restart wakes nothing twice.
          yield* report("waiting", cursor);
        } else if (waiting && !asksPerson(yield* look(STILL_ASKS_MS))) {
          waiting = false;
          yield* report("resumed", `${DateTime.toEpochMillis(yield* DateTime.now)}`);
        }
      }
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("a linked member's requests cannot be followed", { cause }),
    ),
    Effect.andThen(Effect.never),
  );

  /** Waits for the run there to end, then reports it; an unreachable machine is retried. */
  const followRun = Effect.fn("SuperThreadMemberWatch.followRun")(
    function* (
      superThread: Pick<OrchestrationV2AppThread, "id" | "providerInstanceId">,
      run: SuperThreadFollowedRun,
    ) {
      const outcome = yield* forwarding
        .waitForThread(followScope(superThread, run), run.environmentId, {
          threadId: run.threadId,
          runId: run.runId,
          timeoutMs: MAX_WAIT_TIMEOUT_MS,
          untilDelegatedWorkSettled: true,
        })
        .pipe(
          Effect.repeat({ while: (waited) => waited.timedOut }),
          Effect.map((waited): SuperThreadMemberOutcome => {
            const status = waited.resultRun?.status ?? waited.status;
            return status === "completed" || status === "failed" ? status : "stopped";
          }),
          Effect.retry({ schedule: followRetry, while: (error) => !isFinal(error) }),
          // Gone there, or no link to reach it by: the follow ends without a wake.
          Effect.orElseSucceed((): SuperThreadMemberOutcome => "stopped"),
          Effect.raceFirst(followRequests(superThread, run)),
        );
      yield* wake(superThread.id, run, outcome);
    },
    Effect.ignoreCause({ log: true }),
  );

  const follow = (
    superThread: Pick<OrchestrationV2AppThread, "id" | "providerInstanceId">,
    run: SuperThreadFollowedRun,
  ) => {
    const key = `${superThread.id} ${run.environmentId} ${run.threadId} ${run.runId}`;
    if (following.has(key)) return Effect.void;
    return followRun(superThread, run).pipe(
      Effect.ensuring(Effect.sync(() => following.delete(key))),
      Effect.forkIn(followers),
      Effect.tap((fiber) =>
        Effect.sync(() => following.set(key, { owner: superThread.id, fiber })),
      ),
      Effect.asVoid,
    );
  };

  const followAll = (thread: OrchestrationV2AppThread) =>
    Effect.forEach(thread.superThread?.following ?? [], (run) => follow(thread, run), {
      discard: true,
    });

  /** How long until the alarm set at `setAt` should be looked at again; `undefined` once it is gone. */
  const alarmStep = Effect.fnUntraced(function* (superThreadId: ThreadId, setAt: string) {
    const { thread, runs } = yield* projections.getThreadRecords(superThreadId, ["runs"]);
    const alarm = thread.superThread?.alarm;
    if (thread.deletedAt !== null || alarm?.setAt !== setAt) return undefined;
    const dueAt = alarmDueAt(alarm, runs);
    // A busy thread's next turn ends no sooner than now, so its count cannot end within one interval.
    if (dueAt === "busy") return Duration.minutes(alarm.everyMinutes);
    const now = yield* DateTime.now;
    const wait = DateTime.toEpochMillis(dueAt) - DateTime.toEpochMillis(now);
    if (wait > 0) return Duration.millis(wait);
    // The command decides under the thread's lock; this read only times it.
    yield* engine.dispatch({
      type: "super_thread.alarm.ring",
      commandId: alarmRingCommandId(superThreadId, now),
      threadId: superThreadId,
      setAt,
    });
    return ALARM_RECHECK;
  });

  const alarmLoop = Effect.fnUntraced(function* (superThreadId: ThreadId, setAt: string) {
    while (true) {
      const wait = yield* alarmStep(superThreadId, setAt).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("a super thread's alarm failed to ring", { superThreadId, cause }).pipe(
            Effect.as(ALARM_RECHECK),
          ),
        ),
      );
      if (wait === undefined) return;
      yield* Effect.sleep(wait);
    }
  });

  /** Runs one timer per alarm that can ring: settled, archived or deleted ones stop until reopened. */
  const syncAlarm = Effect.fnUntraced(function* (thread: OrchestrationV2AppThread) {
    const setAt =
      thread.deletedAt === null &&
      thread.archivedAt === null &&
      thread.settledOverride !== "settled" &&
      thread.settledAt === null
        ? thread.superThread?.alarm?.setAt
        : undefined;
    const current = alarms.get(thread.id);
    if (current?.setAt === setAt) return;
    alarms.delete(thread.id);
    if (current !== undefined) yield* Fiber.interrupt(current.fiber);
    if (setAt === undefined) return;
    const fiber = yield* alarmLoop(thread.id, setAt).pipe(Effect.forkIn(followers));
    alarms.set(thread.id, { setAt, fiber });
  });

  const superThreadOf = (event: OrchestrationV2DomainEvent) => {
    if (!event.type.startsWith("thread.") || !("lineage" in event.payload)) return undefined;
    return isCoordinator(event.payload) ? event.payload : undefined;
  };

  // Runs for every domain event; most return before any read.
  const handle: SuperThreadMemberWatch["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      const superThread = superThreadOf(event);
      if (superThread !== undefined) {
        yield* syncAlarm(superThread);
        if (superThread.deletedAt === null) yield* followAll(superThread);
        return;
      }
      if (event.type === "thread.tags-updated") {
        if (alarms.has(event.threadId)) yield* syncAlarm(event.payload);
        for (const { owner, fiber } of following.values()) {
          if (owner === event.threadId) yield* Fiber.interrupt(fiber);
        }
      }
      if (event.type === "run.updated") {
        const status = event.payload.status;
        if (status !== "completed" && status !== "failed") return;
        yield* wakeSuperThread(event.threadId, event.payload.id, status);
        return;
      }
      if (
        event.type === "runtime-request.updated" &&
        event.payload.status === "pending" &&
        WAITS_FOR_PERSON.has(event.payload.kind) &&
        event.runId !== undefined
      ) {
        yield* wakeSuperThread(event.threadId, event.runId, "waiting", event.payload.id);
        return;
      }
      // Secret and link cards wait for the person without a runtime request.
      if (
        event.type === "turn-item.updated" &&
        (event.payload.type === "secret_request" || event.payload.type === "link_request") &&
        event.payload.status === "waiting" &&
        event.payload.runId !== null
      ) {
        yield* wakeSuperThread(event.threadId, event.payload.runId, "waiting", event.payload.id);
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("super thread member watch failed on an event", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: SuperThreadMemberWatch["Service"]["start"] = () =>
    forkParked(
      Effect.gen(function* () {
        // Subscribed before the scan, so a change between the two is not missed.
        yield* Stream.runForEach(engine.streamDomainEvents, handle).pipe(
          Effect.ignoreCause({ log: true }),
          Effect.forkIn(followers, { startImmediately: true }),
        );
        // A settled super thread rings and follows nothing until it next unsettles.
        const { threads } = yield* projections.getShellSnapshot({ unsettledOnly: true });
        for (const shell of threads) {
          if (shell.superThread === undefined || !isCoordinator(shell)) continue;
          const thread = yield* projections.getThread(shell.id);
          yield* syncAlarm(thread);
          yield* followAll(thread);
        }
      }).pipe(Effect.ignoreCause({ log: true })),
    );

  return SuperThreadMemberWatch.of({ start, handle });
});

export const layer = Layer.effect(SuperThreadMemberWatch, make);

/** Watches members for the server's lifetime, including what a restart left followed. */
export const layerStarted = Layer.effectDiscard(
  SuperThreadMemberWatch.pipe(Effect.flatMap((watch) => watch.start())),
).pipe(Layer.provide(layer.pipe(Layer.provide(ProjectionStore.layer))));

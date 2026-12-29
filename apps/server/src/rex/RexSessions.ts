import {
  RexOpenError,
  type RexOpenResult,
  type RexReportInput,
  type RexStatus,
} from "@t3tools/contracts/rex";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Random from "effect/Random";

import * as RexCli from "./RexCli.ts";
import * as RexSessionStore from "./RexSessionStore.ts";

/**
 * The session lifecycle of OpenInRex.tla (scripts/self-hosted/rex-open-model), with every design
 * choice on. Each function named after a model action is that action; everything one action does
 * runs under its worktree's lock, so the model's atomic steps stay atomic here.
 */
export interface RexSessionsShape {
  readonly status: () => Effect.Effect<RexStatus>;
  readonly open: (cwd: string) => Effect.Effect<RexOpenResult, RexOpenError>;
  readonly report: (input: RexReportInput) => Effect.Effect<void>;
}

const NOT_SET_UP = "Open in Rex isn't set up on this server";

/** The server provides the real lifecycle; anything built without it has no Rex. */
export const RexSessions = Context.Reference<RexSessionsShape>("t3/rex/RexSessions", {
  defaultValue: () => ({
    status: () => Effect.succeed({ available: false, reason: NOT_SET_UP }),
    open: () => Effect.fail(new RexOpenError({ message: NOT_SET_UP })),
    report: () => Effect.void,
  }),
});

/** How long one click holds a pending session without a report. */
const LeaseDuration = Duration.seconds(30);

/** How often a pending session's size owner is read for the latch. */
const OWNER_POLL = Duration.seconds(1);

/** After this many failed reads in a row Rex is likely down, so the watch slows down. */
const OWNER_POLL_FAILURES = 5;
const OWNER_POLL_UNREACHABLE = Duration.seconds(5);

type LiveRecord = Exclude<RexSessionStore.RexRecord, { readonly st: "intent" }>;

const sessionLabel = (worktree: string, clickId: string) => `${worktree} t3-${clickId}`.slice(-128);

export const make = Effect.fn("RexSessions.make")(function* () {
  const cli = yield* RexCli.RexCli;
  const store = yield* RexSessionStore.RexSessionStore;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const scope = yield* Effect.scope;

  const locks = yield* KeyedLock.make<string>();
  const withLock =
    (cwd: string) =>
    <A, E>(effect: Effect.Effect<A, E>) =>
      locks.withLock(cwd, effect);

  // A client that disconnects interrupts its request, which must not stop between Rex and the record.
  const detached = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join));

  const hostError = (error: { readonly message: string }) =>
    new RexOpenError({ message: error.message });
  const logged = (what: string) => (cause: unknown) =>
    Effect.logWarning(`Open in Rex: ${what}`, { cause });

  const isAlive = (sessionId: string) =>
    cli
      .listSessions()
      .pipe(Effect.map((sessions) => sessions.some((s) => s.sessionId === sessionId)));

  // Timers run outside any request so a lease outlives the click that started it.
  const after = (effect: Effect.Effect<void>) =>
    Effect.sleep(LeaseDuration).pipe(Effect.andThen(effect), Effect.forkIn(scope), Effect.asVoid);

  /**
   * Reap and KillSession: kill a pending session nobody holds, unless an app owns its size now or
   * once did (the latch).
   */
  const reapOnce = Effect.fn("RexSessions.reap")(function* (cwd: string) {
    const rec = yield* store.get(cwd);
    if (rec?.st !== "pending" || rec.holders.length > 0) return;
    if (!(yield* isAlive(rec.sessionId))) return yield* store.set(cwd, undefined);
    if (rec.saw || (yield* cli.takenOver(rec.sessionId))) {
      return yield* store.set(cwd, { st: "confirmed", sessionId: rec.sessionId });
    }
    yield* cli.kill(rec.sessionId);
    yield* store.set(cwd, undefined);
  });

  // A failed read is never "gone" and never "unowned": try again after another lease.
  const reap = (cwd: string): Effect.Effect<void> =>
    reapOnce(cwd).pipe(
      Effect.catch((cause) =>
        logged("could not reap a pending session")(cause).pipe(
          Effect.andThen(after(withLock(cwd)(reap(cwd)))),
        ),
      ),
    );

  /**
   * OwnerSettles: the first time an app owns a pending session's size, persist that, so the reap
   * still counts it after the app disconnects or the server restarts. Answers whether to keep
   * watching.
   */
  const latchOwner = Effect.fn("RexSessions.latchOwner")(function* (
    cwd: string,
    sessionId: string,
  ) {
    const rec = yield* store.get(cwd);
    if (rec?.st !== "pending" || rec.sessionId !== sessionId || rec.saw) return false;
    if (!(yield* cli.takenOver(sessionId))) return true;
    yield* store.set(cwd, { ...rec, saw: true });
    return false;
  });

  const watchers = yield* FiberMap.make<string>();
  const watchOwner = (cwd: string, sessionId: string) => {
    const tick = (failures: number): Effect.Effect<void> =>
      Effect.sleep(failures < OWNER_POLL_FAILURES ? OWNER_POLL : OWNER_POLL_UNREACHABLE).pipe(
        Effect.andThen(withLock(cwd)(latchOwner(cwd, sessionId))),
        Effect.matchEffect({
          // A failed read is not an owner; look again on the next tick.
          onFailure: () => tick(failures + 1),
          onSuccess: (again) => (again ? tick(0) : Effect.void),
        }),
      );
    return FiberMap.run(watchers, `${cwd}\0${sessionId}`, tick(0), { onlyIfMissing: true }).pipe(
      Effect.asVoid,
    );
  };

  /**
   * Startup's intent branch: the labelled session, if `rex new` made it, becomes pending with no
   * holder, so the size-checked reap decides it. A retry may run after a later click replaced the
   * intent, whose record it must leave alone.
   */
  const resolveIntent = Effect.fn("RexSessions.resolveIntent")(function* (
    cwd: string,
    label: string,
  ) {
    const rec = yield* store.get(cwd);
    if (rec?.st !== "intent" || rec.label !== label) return;
    const found = (yield* cli.listSessions()).find((session) => session.label === label);
    yield* store.set(
      cwd,
      found === undefined
        ? undefined
        : { st: "pending", sessionId: found.sessionId, holders: [], saw: false },
    );
    if (found !== undefined) yield* watchOwner(cwd, found.sessionId);
    yield* reap(cwd);
  });

  const resolveIntentOrRetry = (cwd: string, label: string): Effect.Effect<void> =>
    resolveIntent(cwd, label).pipe(
      Effect.catch((cause) =>
        logged("could not look for a session an earlier request created")(cause).pipe(
          Effect.andThen(after(withLock(cwd)(resolveIntentOrRetry(cwd, label)))),
        ),
      ),
    );

  const leaseEnds = Effect.fn("RexSessions.leaseEnds")(function* (cwd: string, clickId: string) {
    const rec = yield* store.get(cwd);
    if (rec?.st !== "pending" || !rec.holders.includes(clickId)) return;
    yield* store.set(cwd, { ...rec, holders: rec.holders.filter((h) => h !== clickId) });
    yield* reap(cwd);
  });

  const armLease = (cwd: string, clickId: string) =>
    after(
      withLock(cwd)(leaseEnds(cwd, clickId).pipe(Effect.catch(logged("could not end a lease")))),
    );

  const checkRecord = Effect.fn("RexSessions.checkRecord")(function* (cwd: string) {
    let rec = yield* store.get(cwd);
    // The model never sees an intent here; code can, after `rex new` and the lookup both failed.
    if (rec?.st === "intent") {
      yield* resolveIntent(cwd, rec.label);
      rec = yield* store.get(cwd);
    }
    if (rec === undefined || rec.st === "intent") return undefined;
    return (yield* isAlive(rec.sessionId)) ? rec : undefined;
  });

  const reuse = Effect.fn("RexSessions.reuse")(function* (
    cwd: string,
    clickId: string,
    rec: LiveRecord,
  ) {
    if (rec.st === "pending") {
      yield* store.set(cwd, { ...rec, holders: [...rec.holders, clickId] });
      yield* armLease(cwd, clickId);
    }
    return rec.sessionId;
  });

  const writeIntent = (cwd: string, label: string) => store.set(cwd, { st: "intent", label });

  const rexNew = (cwd: string, label: string) =>
    cli.create(label, cwd).pipe(Effect.tapError(() => resolveIntentOrRetry(cwd, label)));

  const recordPending = Effect.fn("RexSessions.recordPending")(function* (
    cwd: string,
    clickId: string,
    sessionId: string,
  ) {
    yield* store.set(cwd, { st: "pending", sessionId, holders: [clickId], saw: false });
    yield* armLease(cwd, clickId);
    yield* watchOwner(cwd, sessionId);
    return sessionId;
  });

  const receiveOpen = Effect.fn("RexSessions.receiveOpen")(function* (
    cwd: string,
    clickId: string,
  ) {
    const live = yield* checkRecord(cwd);
    if (live !== undefined) return yield* reuse(cwd, clickId, live);
    const label = sessionLabel(path.basename(cwd), clickId);
    yield* writeIntent(cwd, label);
    const sessionId = yield* rexNew(cwd, label);
    return yield* recordPending(cwd, clickId, sessionId);
  });

  const receiveConfirm = Effect.fn("RexSessions.receiveConfirm")(function* (
    cwd: string,
    sessionId: string,
  ) {
    const rec = yield* store.get(cwd);
    if (rec?.st === "pending" && rec.sessionId === sessionId) {
      yield* store.set(cwd, { st: "confirmed", sessionId });
    }
  });

  const receiveAbandon = Effect.fn("RexSessions.receiveAbandon")(function* (
    cwd: string,
    clickId: string,
    sessionId: string,
  ) {
    const rec = yield* store.get(cwd);
    if (rec?.st !== "pending" || rec.sessionId !== sessionId) return;
    yield* store.set(cwd, { ...rec, holders: rec.holders.filter((h) => h !== clickId) });
    yield* reap(cwd);
  });

  /** Pending sessions get a fresh lease per holder instead of a kill; intents are looked up. */
  const startup = Effect.fn("RexSessions.startup")(function* (
    cwd: string,
    rec: RexSessionStore.RexRecord,
  ) {
    if (rec.st === "intent") return yield* resolveIntentOrRetry(cwd, rec.label);
    if (rec.st !== "pending") return;
    for (const holder of rec.holders) yield* armLease(cwd, holder);
    yield* watchOwner(cwd, rec.sessionId);
    if (rec.holders.length === 0) yield* reap(cwd);
  });

  // Each recorded worktree is locked before any request can reach it and unlocked once its
  // startup is done; worktrees without a record take requests at once.
  for (const [cwd, rec] of yield* store.all()) {
    yield* withLock(cwd)(startup(cwd, rec)).pipe(Effect.forkIn(scope, { startImmediately: true }));
  }

  const open = Effect.fn("RexSessions.open")(function* (cwd: string) {
    const status = yield* cli.status();
    if (!status.available) return yield* new RexOpenError({ message: status.reason });
    // `rex new` starts a session even in a folder that doesn't exist.
    const isFolder = yield* fileSystem.stat(cwd).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
    if (!isFolder)
      return yield* new RexOpenError({ message: `${cwd} isn't a folder on this host` });
    const clickId = (yield* Random.nextIntBetween(0, 0xffffffff)).toString(16).padStart(8, "0");
    const sessionId = yield* detached(withLock(cwd)(receiveOpen(cwd, clickId))).pipe(
      Effect.mapError(hostError),
    );
    return { clickId, sessionId, hostId: status.hostId };
  });

  const report = (input: RexReportInput) =>
    detached(
      withLock(input.cwd)(
        input.outcome === "confirm"
          ? receiveConfirm(input.cwd, input.sessionId)
          : receiveAbandon(input.cwd, input.clickId, input.sessionId),
      ),
    ).pipe(Effect.catch(logged(`could not record ${input.outcome}`)));

  return { status: cli.status, open, report } satisfies RexSessionsShape;
});

export const layer = Layer.effect(RexSessions, make()).pipe(
  Layer.provide(Layer.mergeAll(RexCli.layer, RexSessionStore.layer)),
);

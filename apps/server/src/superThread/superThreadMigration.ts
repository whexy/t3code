// oxlint-disable effecttsgo/node-builtin-import -- randomUUID only makes a move's command id unique; the expected group keeps it from repeating
import * as NodeCrypto from "node:crypto";

import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread, ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import { isCoordinator, superThreadGroup } from "./superThreadGroup.ts";

type Threads = ThreadManagement.ThreadManagementService["Service"];

/**
 * Whether the thread is in `group` now. A refused move is not retried under the same command id,
 * so each attempt gets its own; the expected group makes running again change nothing.
 */
const joinGroup = (
  threads: Threads,
  threadId: ThreadId,
  group: ThreadGroup,
  expectedGroup: ThreadGroup | null,
) =>
  threads
    .dispatch({
      type: "thread.group.set",
      commandId: CommandId.make(`super-thread:migrate:${NodeCrypto.randomUUID()}`),
      threadId,
      group,
      expectedGroup,
    })
    .pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

/**
 * Puts a super thread from before thread groups, and every member here it recorded, in its group.
 * A member a person already put in another group stays there. Members on other machines are left
 * as they are: this server cannot write there. The super thread moves last, since the group it
 * leaves names the members still to move, and the list empties only once every move landed.
 */
const migrateSuperThread = Effect.fnUntraced(function* (
  threads: Threads,
  hereId: EnvironmentId,
  thread: OrchestrationV2AppThread,
) {
  const recorded = thread.superThread?.members ?? [];
  if (recorded.length === 0) return;
  const group = isCoordinator(thread) ? superThreadGroup(thread) : undefined;
  let joined = true;
  if (group !== undefined) {
    const previous = thread.group != null && thread.group.id !== group.id ? thread.group : null;
    // Launches after the move to thread groups formed a group of their own; it moves along.
    if (previous !== null) {
      const { threads: grouped } = yield* threads.getShellSnapshot({ groupId: previous.id });
      for (const member of grouped) {
        if (member.id !== thread.id && member.group != null)
          joined = (yield* joinGroup(threads, member.id, group, member.group)) && joined;
      }
    }
    for (const member of recorded) {
      if (member.environmentId !== hereId) continue;
      const shell = yield* threads.getThreadShell(member.threadId);
      if (shell === null || shell.deletedAt !== null || shell.group != null) continue;
      joined = (yield* joinGroup(threads, member.threadId, group, null)) && joined;
    }
    if (!joined) return;
    if (!(yield* joinGroup(threads, thread.id, group, thread.group ?? null))) return;
  }
  yield* threads.dispatch({
    type: "super_thread.members.migrated",
    commandId: CommandId.make(`super-thread:members-migrated:${thread.id}`),
    threadId: thread.id,
  });
});

/**
 * Migrates every super thread still holding a recorded member list, while Thread groups is on. One
 * that could not finish keeps its list and is tried again at the next start or turn on.
 */
export const migrateSuperThreads = Effect.fn("SuperThread.migrateSuperThreads")(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  if (!(yield* settings.getSettings).threadGroupsEnabled) return;
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const rows = yield* sql<{ readonly thread_id: ThreadId }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE json_array_length(payload_json, '$.superThread.members') > 0
      AND deleted_at IS NULL
  `;
  for (const { thread_id } of rows) {
    yield* threads.getThreadRecords(thread_id, []).pipe(
      Effect.flatMap(({ thread }) => migrateSuperThread(threads, hereId, thread)),
      Effect.ignoreCause({ log: true }),
    );
  }
});

/** Runs once at startup, and again whenever Thread groups turns on. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const run = migrateSuperThreads().pipe(Effect.ignoreCause({ log: true }));
    yield* forkParked(
      Effect.gen(function* () {
        yield* run;
        let enabled = (yield* settings.getSettings).threadGroupsEnabled;
        yield* Stream.runForEach(settings.streamChanges, (next) => {
          const turnedOn = next.threadGroupsEnabled && !enabled;
          enabled = next.threadGroupsEnabled;
          return turnedOn ? run : Effect.void;
        });
      }).pipe(Effect.ignoreCause({ log: true })),
    );
  }),
);

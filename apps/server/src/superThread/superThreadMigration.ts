import {
  CommandId,
  type EnvironmentId,
  type OrchestrationV2AppThread,
  type ThreadGroup,
  type ThreadId,
} from "@t3tools/contracts";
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

/** Keyed by super thread and thread, so running again changes nothing. */
const joinGroup = (
  threads: Threads,
  superThreadId: ThreadId,
  threadId: ThreadId,
  group: ThreadGroup,
  expectedGroup: ThreadGroup | null,
) =>
  threads
    .dispatch({
      type: "thread.group.set",
      commandId: CommandId.make(`super-thread:migrate:${superThreadId}:${threadId}`),
      threadId,
      group,
      expectedGroup,
    })
    .pipe(Effect.ignore);

/**
 * Puts a super thread from before thread groups, and every member here it recorded, in its group.
 * A member a person already put in another group stays there. Members on other machines are left
 * as they are: this server cannot write there.
 */
const migrateSuperThread = Effect.fnUntraced(function* (
  threads: Threads,
  hereId: EnvironmentId,
  thread: OrchestrationV2AppThread,
) {
  const recorded = thread.superThread?.members;
  if (recorded === undefined) return;
  const group = isCoordinator(thread) ? superThreadGroup(thread) : undefined;
  if (group !== undefined) {
    const previous = thread.group != null && thread.group.id !== group.id ? thread.group : null;
    yield* joinGroup(threads, thread.id, thread.id, group, thread.group ?? null);
    // Launches after the move to thread groups formed a group of their own; it moves along.
    if (previous !== null) {
      const { threads: grouped } = yield* threads.getShellSnapshot({ groupId: previous.id });
      for (const member of grouped) {
        if (member.id !== thread.id)
          yield* joinGroup(threads, thread.id, member.id, group, previous);
      }
    }
    for (const member of recorded) {
      if (member.environmentId !== hereId) continue;
      const shell = yield* threads
        .getThreadShell(member.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell === null || shell.group != null) continue;
      yield* joinGroup(threads, thread.id, member.threadId, group, null);
    }
  }
  yield* threads.dispatch({
    type: "super_thread.members.migrated",
    commandId: CommandId.make(`super-thread:members-migrated:${thread.id}`),
    threadId: thread.id,
  });
});

/** Migrates every super thread still holding a recorded member list, while Thread groups is on. */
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
    WHERE json_extract(payload_json, '$.superThread.members') IS NOT NULL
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

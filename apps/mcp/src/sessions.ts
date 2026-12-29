import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { OrchestrationThreadSearchMatch } from "@t3tools/contracts/threadSearch";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";

import { selectedReasoningEffort } from "./agents.ts";
import { sessionState, turnTimes } from "./status.ts";

/** Letters and digits in any script, so spoken fragments and CJK titles both match. */
const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);

/** A thread as list_sessions reports it, without its sidebar marks. */
export function presentSession(thread: EnvironmentThreadShell, projectName: string) {
  return {
    server_id: thread.environmentId,
    session_id: thread.id,
    project_id: thread.projectId,
    project_name: projectName,
    title: thread.title,
    agent: thread.modelSelection.instanceId,
    model: thread.modelSelection.model,
    reasoning_effort: selectedReasoningEffort(thread.modelSelection),
    state: sessionState({
      runtime: thread.runtime,
      latestRun: thread.latestRun,
      waiting: thread.hasPendingApprovals || thread.hasPendingUserInput,
    }),
    created_at: thread.createdAt,
    updated_at: thread.updatedAt,
    turn: turnTimes(thread.latestRun),
  };
}

/**
 * How the user has filed a session in T3 Code's sidebar. The server keeps a
 * snooze stored after its time passes or a request wakes the session early.
 */
export const sessionMarks = (
  thread: ThreadSnoozeShell &
    Pick<EnvironmentThreadShell, "archivedAt" | "settledOverride" | "pinnedAt" | "snoozedUntil">,
  now: string,
) => ({
  settled: thread.settledOverride === "settled",
  pinned: thread.pinnedAt !== null,
  snoozed_until: effectiveSnoozed(thread, { now }) ? thread.snoozedUntil : null,
  archived: thread.archivedAt !== null,
});

/** Where a query matched: the title, or a message the server's search found. */
export type SessionMatch =
  | { readonly in: "title" }
  | { readonly in: "user_message" | "assistant_message"; readonly snippet: string };

/**
 * Sessions, most recently updated first. A query matches when every word is in
 * the title or the server's message search matched the session. Subagent
 * threads belong to their parent session, as in T3 Code's sidebar.
 */
export function findSessions(
  sources: ReadonlyArray<{
    readonly serverId: string;
    readonly shell: {
      readonly projects: ReadonlyArray<OrchestrationProjectShell>;
      readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
    };
    readonly search?: { readonly matches: ReadonlyArray<OrchestrationThreadSearchMatch> };
  }>,
  filter: {
    readonly projectId?: string | undefined;
    readonly query?: string | undefined;
    readonly limit: number;
    readonly now: string;
  },
) {
  const query = (filter.query ?? "").trim().toLowerCase();
  const queryWords = words(query);
  // Symbols and emoji hold no word, so they match as typed.
  const wanted = queryWords.length === 0 && query !== "" ? [query] : queryWords;
  const matches = sources
    .flatMap(({ serverId, shell, search }) => {
      const projectNames = new Map(shell.projects.map((project) => [project.id, project.title]));
      const messageMatches = new Map<string, SessionMatch>();
      for (const match of search?.matches ?? []) {
        if (messageMatches.has(match.threadId)) continue;
        messageMatches.set(match.threadId, {
          in: match.source === "user" ? "user_message" : "assistant_message",
          snippet: match.snippet,
        });
      }
      return shell.threads
        .filter((thread) => thread.lineage.relationshipToParent !== "subagent")
        .filter((thread) => filter.projectId === undefined || thread.projectId === filter.projectId)
        .flatMap((source) => {
          const title = source.title.toLowerCase();
          const match: SessionMatch | undefined =
            wanted.length === 0
              ? undefined
              : wanted.every((word) => title.includes(word))
                ? { in: "title" }
                : messageMatches.get(source.id);
          if (wanted.length > 0 && match === undefined) return [];
          const thread = presentThreadShell(EnvironmentId.make(serverId), source);
          return [
            {
              ...presentSession(thread, projectNames.get(source.projectId) ?? source.projectId),
              ...sessionMarks(thread, filter.now),
              ...(match === undefined ? {} : { match }),
            },
          ];
        });
    })
    .toSorted((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at));
  const sessions = matches.slice(0, filter.limit);
  return { sessions, more_sessions: matches.length - sessions.length };
}

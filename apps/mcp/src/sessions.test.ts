import { ProjectId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { findSessions } from "./sessions.ts";
import { at, NOW, projectShell, shellSnapshot, threadShell, utc } from "./testing.ts";

/** A session whose latest run completed at `updatedSecond`. */
const session = (
  id: string,
  title: string,
  updatedSecond: number,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
) =>
  threadShell(id, {
    title,
    latestRunCompletedAt: utc(updatedSecond),
    updatedAt: utc(updatedSecond),
    ...overrides,
  });

const t3code = projectShell("project-1", { title: "t3code" });
const dotfiles = projectShell("project-2", { title: "dotfiles" });
const home = shellSnapshot(
  [t3code, dotfiles],
  [
    session("flaky", "Fix the flaky test", 5),
    session("waiting", "Bump the nix flake", 9, {
      projectId: dotfiles.id,
      status: "waiting",
      activityRunStatus: "waiting",
      latestRunCompletedAt: null,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("request-1"),
        kind: "command",
        createdAt: utc(9),
      },
    }),
    session("cjk", "修复测试超时", 7),
    // Subagents are reached through their parent session, as in the sidebar.
    session("subagent", "Flaky test investigation", 10, {
      lineage: {
        parentThreadId: ThreadId.make("flaky"),
        relationshipToParent: "subagent",
        rootThreadId: ThreadId.make("flaky"),
      },
    }),
  ],
);
const work = shellSnapshot(
  [projectShell("project-3", { title: "api" })],
  [
    session("running", "Flaky CI on main", 8, {
      projectId: ProjectId.make("project-3"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "opus",
        options: [{ id: "effort", value: "max" }],
      },
      status: "running",
      activityRunStatus: "running",
      activeRunId: RunId.make("running-run"),
      latestRunCompletedAt: null,
    }),
  ],
);
const servers = [
  { serverId: "home", shell: home },
  { serverId: "work", shell: work },
];

describe("findSessions", () => {
  it("lists the most recently active sessions first across servers, with their state", () => {
    const listed = findSessions(servers, { limit: 3, now: NOW });
    expect(
      listed.sessions.map(({ server_id, session_id, state }) => [server_id, session_id, state]),
    ).toEqual([
      ["home", "waiting", "waiting"],
      ["work", "running", "running"],
      ["home", "cjk", "completed"],
    ]);
    expect(listed.sessions[1]).toMatchObject({
      project_name: "api",
      agent: "claudeAgent",
      model: "opus",
      reasoning_effort: "max",
      created_at: at(1),
      updated_at: at(8),
      turn: { started_at: at(2), completed_at: null },
    });
    expect(listed.sessions[2]?.turn).toEqual({ started_at: at(2), completed_at: at(7) });
    expect(listed.sessions[0]?.reasoning_effort).toBeNull();
    expect(listed.more_sessions).toBe(1);
  });

  it("narrows by project and by every word of the query", () => {
    const ids = (filter: { readonly projectId?: string; readonly query?: string }) =>
      findSessions(servers, { ...filter, limit: 10, now: NOW }).sessions.map(
        (listed) => listed.session_id,
      );
    expect(ids({ query: "flaky TEST." })).toEqual(["flaky"]);
    expect(ids({ query: "flaky" })).toEqual(["running", "flaky"]);
    expect(ids({ query: "测试" })).toEqual(["cjk"]);
    expect(ids({ query: "->" })).toEqual([]);
    expect(ids({ projectId: dotfiles.id })).toEqual(["waiting"]);
    expect(ids({ projectId: t3code.id, query: "nix" })).toEqual([]);
  });

  it("reports how the last run ended once it has settled, and idle before any run", () => {
    const states = findSessions(
      [
        {
          serverId: "home",
          shell: shellSnapshot(
            [t3code],
            [
              session("stopped", "Stopped", 4, { status: "interrupted" }),
              session("broken", "Broken", 3, { status: "failed" }),
              session("fresh", "Fresh", 2, {
                status: "idle",
                latestRunId: null,
                latestRunRequestedAt: null,
                latestRunStartedAt: null,
                latestRunCompletedAt: null,
              }),
            ],
          ),
        },
      ],
      { limit: 10, now: NOW },
    ).sessions.map((listed) => [listed.session_id, listed.state, listed.turn]);
    expect(states).toEqual([
      ["stopped", "interrupted", { started_at: at(2), completed_at: at(4) }],
      ["broken", "failed", { started_at: at(2), completed_at: at(3) }],
      ["fresh", "idle", null],
    ]);
  });
});

it("reports a snooze only while it hides the session", () => {
  const snoozed = { snoozedUntil: utc(20), snoozedAt: utc(6) };
  const snoozes = (now: string) =>
    Object.fromEntries(
      findSessions(
        [
          {
            serverId: "home",
            shell: shellSnapshot(
              [t3code],
              [
                session("asleep", "Asleep", 5, snoozed),
                session("failed-since", "Failed since", 8, { ...snoozed, status: "failed" }),
              ],
            ),
          },
        ],
        { limit: 10, now },
      ).sessions.map((listed) => [listed.session_id, listed.snoozed_until]),
    );
  expect(snoozes(at(10))).toEqual({ asleep: at(20), "failed-since": null });
  expect(snoozes(at(20))).toEqual({ asleep: null, "failed-since": null });
});

describe("findSessions message search", () => {
  it("adds sessions the server's search matched in their messages, and reports their marks", () => {
    const olderSettled = session("older", "Tidy the README", 3, {
      settledOverride: "settled",
      settledAt: utc(4),
    });
    const listed = findSessions(
      [
        {
          serverId: "home",
          shell: shellSnapshot(
            [t3code],
            [
              session("flaky", "Fix the flaky test", 5, { pinnedAt: utc(6) }),
              session("retry", "Speed up CI", 8),
              olderSettled,
            ],
          ),
          search: {
            matches: [
              {
                threadId: ThreadId.make("retry"),
                projectId: t3code.id,
                source: "assistant",
                snippet: "the flaky retry loop",
                messageCreatedAt: at(7),
              },
              {
                threadId: ThreadId.make("older"),
                projectId: t3code.id,
                source: "user",
                snippet: "a flaky link",
                messageCreatedAt: at(2),
              },
              // A title match wins over the same session's message match.
              {
                threadId: ThreadId.make("flaky"),
                projectId: t3code.id,
                source: "user",
                snippet: "flaky again",
                messageCreatedAt: at(4),
              },
            ],
          },
        },
      ],
      { query: "flaky", limit: 10, now: NOW },
    );
    expect(
      listed.sessions.map(({ session_id, match, settled, pinned }) => ({
        session_id,
        match,
        settled,
        pinned,
      })),
    ).toEqual([
      {
        session_id: "retry",
        match: { in: "assistant_message", snippet: "the flaky retry loop" },
        settled: false,
        pinned: false,
      },
      { session_id: "flaky", match: { in: "title" }, settled: false, pinned: true },
      {
        session_id: "older",
        match: { in: "user_message", snippet: "a flaky link" },
        settled: true,
        pinned: false,
      },
    ]);
  });
});

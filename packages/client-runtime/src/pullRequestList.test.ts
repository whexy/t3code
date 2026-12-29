import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestListEntry } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";

import {
  DEFAULT_PR_LIST_CONTROLS,
  filterPullRequestList,
  pullRequestListCoveredRepositories,
  pullRequestViewMatches,
  type PullRequestListControls,
} from "./pullRequestList.ts";

function entry(
  number: number,
  createdAt: string,
  updatedAt: string,
  labels: ReadonlyArray<string> = [],
): PullRequestListEntry {
  return {
    provider: SourceControlProviderKind.make("github"),
    host: "github.com",
    projectId: ProjectId.make("project"),
    projectTitle: "code",
    repository: "t3/code",
    number,
    title: `PR ${number}`,
    url: `https://github.com/t3/code/pull/${number}`,
    author: null,
    headBranch: "feature",
    baseBranch: "main",
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 0,
    deletions: 0,
    createdAt,
    updatedAt,
    viewerReviewRequested: false,
    labels: labels.map((name) => ({ name, color: null })),
  };
}

const entries = [
  entry(1, "2026-01-03T00:00:00Z", "2026-02-01T00:00:00Z", ["Bug"]),
  entry(2, "2026-01-01T00:00:00Z", "2026-02-03T00:00:00Z"),
  entry(3, "2026-01-02T00:00:00Z", "not a date", ["docs"]),
];

const numbers = (controls: Partial<PullRequestListControls>, query = "") =>
  filterPullRequestList(
    entries,
    { ...DEFAULT_PR_LIST_CONTROLS, ...controls },
    {},
    query,
    new Set(),
  ).map((pullRequest) => pullRequest.number);

describe("filterPullRequestList", () => {
  it("orders by each sort mode, treating unparsable dates as oldest", () => {
    expect(numbers({ sort: "updated" })).toEqual([2, 1, 3]);
    expect(numbers({ sort: "oldest" })).toEqual([3, 1, 2]);
    expect(numbers({ sort: "created" })).toEqual([1, 3, 2]);
  });

  it("matches included and excluded labels case-insensitively", () => {
    expect(numbers({ filters: { labels: [["bug", "DOCS"]] } })).toEqual([1, 3]);
    expect(numbers({}, "-label:BUG")).toEqual([2, 3]);
  });
});

it("tells apart saved views that differ only in the upstream filter", () => {
  const view = (upstream?: "only" | "hide") => ({
    environmentId: null,
    controls: { ...DEFAULT_PR_LIST_CONTROLS, filters: { upstream } },
    query: "",
  });
  expect(pullRequestViewMatches(view("hide"), view("hide"))).toBe(true);
  expect(pullRequestViewMatches(view("hide"), view())).toBe(false);
  expect(pullRequestViewMatches(view("hide"), view("only"))).toBe(false);
});

describe("pullRequestListCoveredRepositories", () => {
  const clone = (id: string, repository: string, fork?: string) => ({
    id,
    environmentId: "server",
    repositoryIdentity: {
      canonicalKey: `github.com/${repository}`,
      locator: { remoteUrl: `https://github.com/${repository}.git` },
      ...(fork
        ? {
            origin: {
              canonicalKey: `github.com/${fork}`,
              remoteUrl: `git@github.com:${fork}.git`,
            },
          }
        : {}),
    },
  });
  const fork = clone("fork", "acme/web", "me/web");
  const covered = (
    projects: ReadonlyArray<ReturnType<typeof clone>>,
    upstream: "only" | "hide" | undefined,
    head: { readonly readsForkOrigins?: boolean; readonly failed?: string } = {},
  ) =>
    [
      ...pullRequestListCoveredRepositories(
        [
          {
            environmentId: "server",
            upstream,
            head: {
              viewers: {},
              providers: [
                {
                  host: "github.com",
                  kind: SourceControlProviderKind.make("github"),
                  searchesOnHost: true,
                  projectCount: 1,
                  configured: true,
                  detail: null,
                },
              ],
              errors: head.failed
                ? [{ projectId: ProjectId.make(head.failed), projectTitle: "", message: "" }]
                : [],
              readsForkOrigins: head.readsForkOrigins ?? true,
            },
          },
        ],
        projects,
        new Set(["server"]),
      ).keys(),
    ].sort();

  it("covers the repositories of a fork project that the upstream filter let through", () => {
    const [upstreamKey, forkKey] = ["github.com/acme/web", "github.com/me/web"];
    expect(covered([fork], undefined)).toEqual([upstreamKey, forkKey]);
    expect(covered([fork], "hide")).toEqual([forkKey]);
    expect(covered([fork], "only")).toEqual([upstreamKey]);
    // Another project reads the upstream as its own, so the filter treats it as such.
    const both = [fork, clone("clone", "acme/web")];
    expect(covered(both, "hide")).toEqual([upstreamKey, forkKey]);
    expect(covered(both, "only")).toEqual([]);
    expect(covered([fork], undefined, { failed: "fork" })).toEqual([]);
    // An older server reads only the upstream, whatever the filter.
    expect(covered([fork], "hide", { readsForkOrigins: false })).toEqual([upstreamKey]);
  });
});

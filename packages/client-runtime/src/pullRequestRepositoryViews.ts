import type { PullRequestListFilters } from "@t3tools/contracts/pullRequest";

import { sourceControlClients } from "./sourceControlClients.ts";

interface ListedProject {
  readonly id: string;
  readonly environmentId: string;
  readonly repositoryIdentity?: {
    readonly canonicalKey?: string | null;
    readonly locator?: { readonly remoteUrl: string };
    readonly origin?: { readonly canonicalKey: string; readonly remoteUrl?: string };
  } | null;
}

interface ListRead {
  readonly environmentId: string;
  readonly projectId?: string | undefined;
  readonly projectIds?: readonly string[] | undefined;
  readonly upstream?: PullRequestListFilters["upstream"];
  readonly head: { readonly readsForkOrigins?: boolean | undefined };
}

const repositoryKeyOf = (project: ListedProject) =>
  sourceControlClients.canonicalRepositoryKey(
    project.repositoryIdentity?.canonicalKey?.toLowerCase() ?? "",
  );

/** The project as its fork, when the server reads one: only an origin on the upstream's host. */
function forkViewOf<Project extends ListedProject>(project: Project): Project | null {
  const identity = project.repositoryIdentity;
  const origin = identity?.origin;
  if (identity?.locator === undefined || origin?.remoteUrl === undefined) return null;
  const upstreamHost = sourceControlClients.recognizeRemote(identity.locator.remoteUrl);
  const forkHost = sourceControlClients.recognizeRemote(origin.remoteUrl);
  if (upstreamHost === null || forkHost?.baseUrl !== upstreamHost.baseUrl) return null;
  return { ...project, repositoryIdentity: { canonicalKey: origin.canonicalKey } };
}

/**
 * The environment's projects as one list answer read them: a fork's project once per repository,
 * without the repositories the upstream filter left out. Mirrors the server's `repositoryViewsOf`.
 */
export function readRepositoryViews<Project extends ListedProject>(
  projects: readonly Project[],
  read: ListRead,
): readonly Project[] {
  if (read.head.readsForkOrigins !== true) return projects;
  const views = projects
    .filter(
      (project) =>
        project.environmentId === read.environmentId &&
        (read.projectId === undefined || project.id === read.projectId) &&
        (read.projectIds === undefined || read.projectIds.includes(project.id)),
    )
    .map((project) => ({ project, fork: forkViewOf(project) }));
  if (read.upstream === undefined)
    return views.flatMap(({ project, fork }) => (fork === null ? [project] : [fork, project]));
  // A repository some project reads as its own is not anyone's upstream.
  const own = new Set(views.map(({ project, fork }) => repositoryKeyOf(fork ?? project)));
  return read.upstream === "hide"
    ? views.map(({ project, fork }) => fork ?? project)
    : views.flatMap(({ project, fork }) =>
        fork !== null && !own.has(repositoryKeyOf(project)) ? [project] : [],
      );
}

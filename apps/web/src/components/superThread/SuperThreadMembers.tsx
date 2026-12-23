import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ListIcon } from "lucide-react";
import { memo } from "react";

import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { SUPER_THREAD_PANEL_ROW_CLASS, SuperThreadPanelHeading } from "./SuperThreadPanelHeading";
import { SuperThreadStatus } from "./SuperThreadStatus";

// Each row reads only its own thread, so other threads' updates leave the list alone.
const SuperThreadMemberItem = memo(function SuperThreadMemberItem(props: {
  readonly member: ScopedThreadRef;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
}) {
  const gt = useGT();
  const { environmentId, threadId } = props.member;
  const shell = useQuietThreadShell(scopeThreadRef(environmentId, threadId));
  const environment = props.environmentLabelById.get(environmentId);
  if (shell === null || shell.deletedAt !== null) {
    return (
      <li className="list-none px-2.5 py-1.5 text-xs text-muted-foreground">
        {shell === null
          ? environment === undefined
            ? gt`A thread on another environment that this client can't reach right now`
            : gt`A thread on ${{ environment }} that this client can't reach right now`
          : gt`A deleted thread`}
      </li>
    );
  }
  const project = props.projectDisplayNameByKey.get(`${shell.environmentId}:${shell.projectId}`);
  return (
    <li className="list-none">
      <Link
        to="/$environmentId/$threadId"
        params={{ environmentId, threadId }}
        className={SUPER_THREAD_PANEL_ROW_CLASS}
      >
        <span className="flex h-6 min-w-0 items-center gap-2.5">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {shell.title}
          </span>
          {shell.settledOverride === "settled" ? (
            <span className="shrink-0 text-xs text-secondary-label">{gt({
              context: "thread status",
            })`Settled`}</span>
          ) : (
            <SuperThreadStatus thread={shell} />
          )}
        </span>
        <span className="mt-0.5 min-w-0 truncate text-xs text-secondary-label">
          {[project, environment].filter(Boolean).join(" · ")}
        </span>
      </Link>
    </li>
  );
});

/** Members, settled ones included; the sidebar shows only unsettled ones. */
export function SuperThreadMembers(props: {
  readonly members: ReadonlyArray<ScopedThreadRef>;
  /** Whether the panel also shows a map, which already lists some of the group's threads. */
  readonly besideMap: boolean;
}) {
  const gt = useGT();
  const projectGroups = useSidebarProjectGroups();
  const environments = useEnvironmentIdentities();
  const projectDisplayNameByKey = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjects.map(
        (project) => [`${project.environmentId}:${project.id}`, group.displayName] as const,
      ),
    ),
  );
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  if (props.besideMap && props.members.length === 0) return null;
  const title = props.besideMap ? gt`Not on the map` : gt`Threads`;
  return (
    <section aria-label={title} className="space-y-0.5">
      <SuperThreadPanelHeading icon={ListIcon} title={title} count={props.members.length} />
      {props.members.length === 0 ? (
        <p className="px-2.5 py-1 text-sm text-muted-foreground">
          {gt`Threads the agent launches join its group and show up here.`}
        </p>
      ) : (
        <ul className="flex flex-col gap-px">
          {props.members.map((member) => (
            <SuperThreadMemberItem
              key={scopedThreadKey(scopeThreadRef(member.environmentId, member.threadId))}
              member={member}
              projectDisplayNameByKey={projectDisplayNameByKey}
              environmentLabelById={environmentLabelById}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";

import { WorkspaceRootCreateFailedError } from "../workspace/WorkspacePaths.ts";
import {
  ProjectConflictError,
  ProjectInvalidError,
  ProjectOperationError,
} from "./ProjectService.ts";
import { projectMutationFailureMessage } from "./ProjectMutation.ts";

const projectId = ProjectId.make("project-1");

it("names the reason a client can fix and keeps internal failures generic", () => {
  const conflictingProjectId = ProjectId.make("project:existing");
  assert.equal(
    projectMutationFailureMessage(
      new ProjectConflictError({
        projectId,
        workspaceRoot: "/work/taken",
        conflictingProjectId,
      }),
    ),
    "Workspace /work/taken already belongs to project project:existing.",
  );
  assert.equal(
    projectMutationFailureMessage(new ProjectInvalidError({ projectId, detail: "refused folder" })),
    "refused folder",
  );
  assert.equal(
    projectMutationFailureMessage(
      new ProjectOperationError({
        operation: "normalize-workspace",
        projectId,
        workspaceRoot: "/root/denied",
        cause: new WorkspaceRootCreateFailedError({
          workspaceRoot: "/root/denied",
          normalizedWorkspaceRoot: "/root/denied",
          cause: new Error("EACCES"),
        }),
      }),
    ),
    "Failed to create workspace root: /root/denied",
  );
  assert.isUndefined(
    projectMutationFailureMessage(
      new ProjectOperationError({
        operation: "dispatch-project-command",
        projectId,
        cause: new Error("SQLITE_BUSY"),
      }),
    ),
  );
});

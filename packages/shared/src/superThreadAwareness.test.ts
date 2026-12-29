import { describe, expect, it } from "@effect/vitest";
import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";

import {
  type SuperThreadMemberActivity,
  superThreadMembersHoldCompletion,
} from "./superThreadAwareness.ts";

const member = (
  status: SuperThreadMemberActivity["status"],
  request: "command" | "auth_refresh" | null = null,
  pendingBackgroundTasks: SuperThreadMemberActivity["pendingBackgroundTasks"] = [],
): SuperThreadMemberActivity => ({
  status,
  activityRunStatus: null,
  pendingBackgroundTasks,
  pendingRuntimeRequest:
    request === null
      ? null
      : {
          id: RuntimeRequestId.make(`request:${request}`),
          kind: request,
          createdAt: DateTime.makeUnsafe("2026-11-17T12:00:00.000Z"),
        },
});

describe("superThreadMembersHoldCompletion", () => {
  it.each([
    ["no members", [], [], false],
    ["a member still running", [member("completed"), member("running")], [], true],
    ["a member with queued work", [member("queued")], [], true],
    ["every member finished or failed", [member("completed"), member("failed")], [], false],
    [
      "a finished turn awaiting its background command",
      [member("completed", null, [{ taskId: "sleep", kind: "command", awaited: true }])],
      [],
      true,
    ],
    [
      "a finished turn leaving only a dev server running",
      [member("completed", null, [{ taskId: "dev", kind: "command" }])],
      [],
      false,
    ],
    ["a run followed in a linked environment", [member("completed")], [{}], true],
    ["a linked run waiting on the user", [member("running")], [{}, { waiting: true }], false],
    [
      "a member waiting on the user",
      [member("running"), member("running", "command")],
      [{}],
      false,
    ],
    [
      "a finished member whose background task waits on the user",
      [
        member("running"),
        member("completed", null, [
          { taskId: "sign-in", kind: "command", awaited: true, needsUserAction: true },
        ]),
      ],
      [],
      false,
    ],
    ["a member only refreshing its sign-in", [member("running", "auth_refresh")], [], true],
  ] as const)("%s", (_name, members, following, held) => {
    expect(superThreadMembersHoldCompletion(members, following)).toBe(held);
  });
});

import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { superThreadGroupId } from "@t3tools/contracts/superThread";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import type { coordinateThreadGroup, SetThreadGroupInput } from "../operations/commands.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { AtomCommand } from "./runtime.ts";

type Target<Input> = { readonly environmentId: EnvironmentId; readonly input: Input };

interface ChangeCoordinatorInput {
  readonly group: ThreadGroup;
  /** Every thread the client knows, in any group. */
  readonly threads: readonly EnvironmentThreadShell[];
  readonly target: EnvironmentThreadShell;
  readonly action: "create" | "promote" | "demote";
  readonly uuid: () => string;
  readonly instruction?: string;
}

/**
 * The group a demotion leaves. It is named after the coordinator, so a retry sends the remaining
 * members where a failed attempt already moved some. A group the coordinator left after an earlier
 * demotion has that id too; it holds threads of the coordinator's machine or has another name.
 */
function demotedGroupId({ group, threads, target, uuid }: ChangeCoordinatorInput): string {
  const taken = threads.some(
    (thread) =>
      thread.group?.id === target.id &&
      (thread.environmentId === target.environmentId || thread.group.name !== group.name),
  );
  return taken ? uuid() : target.id;
}

/** Appoints or removes a group's coordinator, and moves the group's threads on linked machines. */
export function createChangeCoordinator<A, E, A2, E2>(commands: {
  readonly setGroup: AtomCommand<Target<SetThreadGroupInput>, A, E>;
  readonly coordinateGroup: AtomCommand<
    Target<Parameters<typeof coordinateThreadGroup>[0]>,
    A2,
    E2
  >;
}) {
  const run: AtomCommand<
    ChangeCoordinatorInput,
    {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      /** Why each thread that kept its old group did, once the coordinator was appointed. */
      readonly unmoved: ReadonlyArray<Cause.Cause<E>>;
    },
    E | E2
  >["run"] = Effect.fn("ThreadCommands.changeCoordinator")(function* (registry, input) {
    const { group, target, action } = input;
    const environmentId = target.environmentId;
    const threadId = action === "create" ? ThreadId.make(input.uuid()) : target.id;
    const linked = input.threads.filter(
      (t) => t.group?.id === group.id && t.environmentId !== environmentId,
    );
    const move = (t: EnvironmentThreadShell, id: string) =>
      commands.setGroup.run(registry, {
        environmentId: t.environmentId,
        input: { threadId: t.id, expectedGroup: t.group ?? null, group: { ...group, id } },
      });
    const coordinate = (
      change: Parameters<typeof coordinateThreadGroup>[0]["action"],
    ): Effect.Effect<A2, E2> =>
      commands.coordinateGroup.run(registry, {
        environmentId,
        input: {
          threadId,
          expectedGroup: group,
          action: change,
          linkedMembers: linked.map((t) => ({
            environmentId: t.environmentId,
            threadId: t.id,
            runId: t.source.activeRunId ?? undefined,
          })),
        },
      });
    // Only silence linked members after their coordinator exists. Restore their alerts before removing it.
    if (action === "demote") {
      const groupId = demotedGroupId(input);
      yield* Effect.forEach(linked, (t) => move(t, groupId), { discard: true });
      yield* coordinate({ type: action, groupId });
      return { environmentId, threadId, unmoved: [] };
    }
    yield* coordinate(
      action === "create"
        ? { type: action, templateId: target.id, instruction: input.instruction }
        : { type: action },
    );
    const moves = yield* Effect.forEach(
      linked,
      (t) => Effect.exit(move(t, superThreadGroupId(threadId)!)),
      { concurrency: "unbounded" },
    );
    return {
      environmentId,
      threadId,
      unmoved: moves.flatMap((exit) => (Exit.isFailure(exit) ? [exit.cause] : [])),
    };
  });
  return { label: "change-coordinator", run };
}

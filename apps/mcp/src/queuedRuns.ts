import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

const LANES = ["completion", "notification", "message"] as const;

const requestedAt = (run: OrchestrationV2Run) => DateTime.toEpochMillis(run.requestedAt);

/**
 * Messages waiting on the thread's queue, whether held after a Stop or due after the active run, in
 * the order the server sends them. Must match queuedRunsInDeliveryOrder in the server's
 * QueuedRunOrder.ts, which the bridge cannot import: its build installs no server dependencies.
 */
export function queuedRuns(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
): ReadonlyArray<OrchestrationV2Run> {
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  const laneOf = (run: OrchestrationV2Run): (typeof LANES)[number] => {
    const message = messages.get(run.userMessageId);
    if (message?.delegatedCompletion !== undefined) return "completion";
    return message?.notification === undefined ? "message" : "notification";
  };
  const queued = projection.runs
    .filter((run) => run.status === "queued")
    .toSorted(
      (left, right) =>
        (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
        left.ordinal - right.ordinal,
    );
  // Queue positions order runs only within a lane; the lanes interleave by request time.
  const lanes = LANES.map((lane) => queued.filter((run) => laneOf(run) === lane));
  const ordered: Array<OrchestrationV2Run> = [];
  while (ordered.length < queued.length) {
    const next = lanes
      .filter((lane) => lane.length > 0)
      .reduce((first, lane) => (requestedAt(lane[0]!) < requestedAt(first[0]!) ? lane : first));
    ordered.push(next.shift()!);
  }
  return ordered;
}

import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

const OUTPUT_TYPES: ReadonlySet<string> = new Set([
  "assistant_message",
  "reasoning",
  "proposed_plan",
]);
/** Items during which the model waits for something else. */
const WAIT_TYPES: ReadonlySet<string> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
  "user_input_request",
  "approval_request",
  "secret_request",
  "link_request",
  "handoff_request",
  "compaction",
  "error",
]);

interface ModelTimeSpan {
  readonly kind: "output" | "wait";
  readonly start: number;
  /** Null while the item runs. */
  readonly end: number | null;
}

function modelTimeSpan(
  item: Pick<OrchestrationV2TurnItem, "type" | "startedAt" | "completedAt">,
): ModelTimeSpan | null {
  const kind = OUTPUT_TYPES.has(item.type) ? "output" : WAIT_TYPES.has(item.type) ? "wait" : null;
  if (kind === null || item.startedAt === null) return null;
  return {
    kind,
    start: DateTime.toEpochMillis(item.startedAt),
    end: item.completedAt === null ? null : DateTime.toEpochMillis(item.completedAt),
  };
}

/** The part of a turn in which the model worked: all of it except the waits, which can overlap. */
function measureModelTimeMs(
  turn: { readonly start: number; readonly end: number },
  spans: Iterable<ModelTimeSpan>,
): number {
  const all = [...spans];
  const outputs = all
    .filter((span) => span.kind === "output")
    .map((span) => span.start)
    .sort((a, b) => a - b);
  let waited = 0;
  let cursor = turn.start;
  for (const span of all
    .filter((candidate) => candidate.kind === "wait")
    .sort((a, b) => a.start - b.start)) {
    // Output that starts during a tool means that the tool runs in the background.
    const resumed = outputs.find((start) => start > span.start) ?? turn.end;
    const start = Math.max(cursor, span.start);
    const end = Math.min(turn.end, span.end ?? turn.end, resumed);
    if (end <= start) continue;
    waited += end - start;
    cursor = end;
  }
  return Math.max(0, turn.end - turn.start - waited);
}

const MAX_TURNS = 512;

/**
 * Fills `modelTimeMs` of ended turns from the times of their items. An adapter whose items do not
 * mark real waits, like Claude's, reports the time itself.
 */
export function makeTurnModelTime() {
  const spansByTurn = new Map<string, Map<string, ModelTimeSpan>>();
  // Kept, so that a repeated end of a turn equals the stored one.
  const measured = new Map<string, number>();
  const trim = (map: Map<string, unknown>) => {
    if (map.size > MAX_TURNS) map.delete(map.keys().next().value!);
  };
  return {
    observe: (driver: string, providerInstanceId: string, item: OrchestrationV2TurnItem) => {
      if (driver === "claudeAgent") return;
      const key = `${providerInstanceId}:${item.providerTurnId}`;
      if (item.providerTurnId === null || measured.has(key)) return;
      const span = modelTimeSpan(item);
      if (span === null) return;
      const spans = spansByTurn.get(key) ?? new Map<string, ModelTimeSpan>();
      spans.set(item.id, span);
      spansByTurn.set(key, spans);
      trim(spansByTurn);
    },
    complete: (
      driver: string,
      providerInstanceId: string,
      turn: OrchestrationV2ProviderTurn,
    ): OrchestrationV2ProviderTurn => {
      const { completedAt, startedAt, turnTokenUsage: usage } = turn;
      if (driver === "claudeAgent" || completedAt === null) return turn;
      const key = `${providerInstanceId}:${turn.id}`;
      const spans = spansByTurn.get(key);
      spansByTurn.delete(key);
      if (startedAt === null || !usage?.outputTokens || usage.modelTimeMs !== undefined) {
        return turn;
      }
      const modelTimeMs =
        measured.get(key) ??
        measureModelTimeMs(
          { start: DateTime.toEpochMillis(startedAt), end: DateTime.toEpochMillis(completedAt) },
          spans?.values() ?? [],
        );
      measured.set(key, modelTimeMs);
      trim(measured);
      return modelTimeMs > 0 ? { ...turn, turnTokenUsage: { ...usage, modelTimeMs } } : turn;
    },
  };
}

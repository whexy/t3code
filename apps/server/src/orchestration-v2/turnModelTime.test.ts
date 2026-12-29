import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { makeTurnModelTime } from "./turnModelTime.ts";

const at = (ms: number) => DateTime.makeUnsafe(ms);
const item = (id: string, type: string, start: number, end: number | null) =>
  ({
    id,
    type,
    providerTurnId: "turn",
    startedAt: at(start),
    completedAt: end === null ? null : at(end),
  }) as unknown as OrchestrationV2TurnItem;
const ended = {
  id: "turn",
  startedAt: at(0),
  completedAt: at(10_000),
  turnTokenUsage: {
    usageScope: "main_agent",
    usageStatus: "complete",
    hasSubagents: false,
    inputTokens: 1,
    outputTokens: 100,
  },
} as unknown as OrchestrationV2ProviderTurn;

const measure = (items: readonly OrchestrationV2TurnItem[], driver = "codex") => {
  const time = makeTurnModelTime();
  for (const entry of items) time.observe(driver, "instance", entry);
  const first = time.complete(driver, "instance", ended);
  // A repeated end must equal the stored one, or the server would store it again.
  expect(time.complete(driver, "instance", ended)).toEqual(first);
  return first.turnTokenUsage?.modelTimeMs;
};

it("subtracts tools once where they overlap", () => {
  expect(
    measure([
      item("a", "command_execution", 1000, null),
      item("a", "command_execution", 1000, 4000),
      item("b", "file_search", 2000, 5000),
      item("c", "reasoning", 6000, 7000),
    ]),
  ).toBe(6000);
});

it("counts a background tool only until the model writes again", () => {
  expect(
    measure([
      item("server", "command_execution", 1000, null),
      item("answer", "assistant_message", 2000, 9000),
    ]),
  ).toBe(9000);
});

it("leaves the time to Claude's adapter", () => {
  expect(measure([], "claudeAgent")).toBeUndefined();
});

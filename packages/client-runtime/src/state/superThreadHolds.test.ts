import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { superThreadGroupId } from "@t3tools/contracts/superThread";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  createSuperThreadHolds,
  DISCONNECTED_MEMBERS_HOLD_MS,
  type SuperThreadNotifier,
} from "./superThreadHolds.ts";

const HOME = EnvironmentId.make("home");
const LINKED = EnvironmentId.make("linked");
const superThreadId = ThreadId.make("super-thread");

const shell = (overrides: Partial<OrchestrationV2ThreadShell>) =>
  ({
    group: { id: superThreadGroupId(superThreadId), name: "Group" },
    lineage: { rootThreadId: superThreadId, parentThreadId: null, relationshipToParent: null },
    pendingRuntimeRequest: null,
    ...overrides,
  }) as OrchestrationV2ThreadShell;
const coordinator = shell({
  id: superThreadId,
  superThread: {} as NonNullable<OrchestrationV2ThreadShell["superThread"]>,
  status: "completed",
});
const member = (status: OrchestrationV2ThreadShell["status"]) =>
  shell({ id: ThreadId.make("member"), status });

/** The super thread's environment, observing as the web's notifier does. */
function setup() {
  const notifiers = new Map<EnvironmentId, SuperThreadNotifier>();
  const holds = createSuperThreadHolds(notifiers);
  const observed: boolean[] = [];
  const retain = vi.fn();
  const previous: SuperThreadNotifier["previous"] = new Map();
  const reobserve = () => {
    const membersHold = holds.holds(coordinator);
    observed.push(membersHold);
    previous.set(superThreadId, { raw: coordinator, membersHold });
  };
  notifiers.set(HOME, { previous, gate: { retain }, reobserve });
  const goLive = () => {
    holds.update(HOME, [coordinator]);
    reobserve();
  };
  return { holds, observed, retain, goLive };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("holds through a dropped connection, but not for good", () => {
  const { holds, observed, goLive } = setup();
  holds.update(LINKED, [member("running")]);
  goLive();
  holds.disconnect(LINKED);
  goLive();
  expect(observed).toEqual([true, true]);

  // A client that is offline itself learns nothing about the member.
  holds.disconnect(HOME);
  vi.advanceTimersByTime(DISCONNECTED_MEMBERS_HOLD_MS * 2);
  goLive();
  expect(observed.at(-1)).toBe(true);

  vi.advanceTimersByTime(DISCONNECTED_MEMBERS_HOLD_MS);
  expect(observed.at(-1)).toBe(false);
});

it("observes a super thread again when a member elsewhere changes its hold", () => {
  const { holds, observed, retain, goLive } = setup();
  goLive();
  // Its machine connected after the completion was passed over.
  holds.update(LINKED, [member("running")]);
  expect(observed).toEqual([false, true]);
  expect(retain).toHaveBeenCalledExactlyOnceWith(new Set());

  holds.update(LINKED, [member("running")]);
  expect(observed).toHaveLength(2);
  holds.update(LINKED, [member("completed")]);
  expect(observed).toEqual([false, true, false]);
  holds.update(LINKED, [member("running")]);
  expect(observed.at(-1)).toBe(true);
  expect(retain).toHaveBeenCalledOnce();
});

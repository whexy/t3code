import { describe, expect, it } from "vite-plus/test";

import { createFreshSideChats } from "./freshSideChats";

const NOTHING = { draft: { text: " ", attachments: [] }, queuedMessages: [] };

describe("createFreshSideChats", () => {
  it("abandons a fresh side chat only once its last screen leaves", () => {
    const fresh = createFreshSideChats();
    fresh.mark("a");
    fresh.enter("a");
    // Maximizing mounts the full-screen copy before the inspector copy unmounts.
    fresh.enter("a");
    fresh.leave("a");
    expect(fresh.takeAbandoned("a", NOTHING)).toBe(false);
    fresh.leave("a");
    expect(fresh.takeAbandoned("a", NOTHING)).toBe(true);
    expect(fresh.takeAbandoned("a", NOTHING)).toBe(false);
  });

  it("keeps a side chat with a draft or a first message still being sent", () => {
    const fresh = createFreshSideChats();
    fresh.mark("a");
    fresh.enter("a");
    fresh.leave("a");
    const draft = { text: "typed", attachments: [] };
    expect(fresh.takeAbandoned("a", { ...NOTHING, draft })).toBe(false);
    expect(fresh.takeAbandoned("a", { ...NOTHING, queuedMessages: [{}] })).toBe(false);
  });

  it("never abandons a side chat this device did not start empty", () => {
    const fresh = createFreshSideChats();
    fresh.enter("b");
    fresh.leave("b");
    expect(fresh.takeAbandoned("b", NOTHING)).toBe(false);
  });
});

import type { ThreadTip } from "@t3tools/contracts/orchestrationV2";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";

/** Notifications show text as is, so Markdown marks would only be noise. */
const plainText = (markdown: string) =>
  markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>)\s+/gm, "")
    .replace(/\*\*|~~|`+/g, "")
    .replace(/\s*\n\s*/g, "\n")
    .trim();

/**
 * The pinned tip as notification text. A failed run never got to update its tip, so what the tip
 * says, such as "Safe to settle", may no longer hold.
 */
export function pushTipText(
  tip: ThreadTip | null | undefined,
  phase: RelayAgentActivityState["phase"] | undefined,
): string | undefined {
  if (tip == null) return undefined;
  if (phase !== "completed" && phase !== "waiting_for_approval" && phase !== "waiting_for_input") {
    return undefined;
  }
  return plainText(`${tip.title}\n${tip.body}`) || undefined;
}

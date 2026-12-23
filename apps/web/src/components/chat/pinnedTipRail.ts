import {
  THREAD_DETAILS_CARD_GAP,
  type resolveThreadDetailsCardLayout,
} from "./threadDetailsCardLayout";

/** Below this, a tip shows little more than its title and reads better above the composer. */
const MIN_RAIL_TIP_HEIGHT = 160;

/**
 * The space left under the inline details card. It comes from the card's full height, which the
 * tip never changes, so moving the tip cannot resize the card and bounce it back.
 */
export function resolvePinnedTipRail(
  card: ReturnType<typeof resolveThreadDetailsCardLayout>,
  cardContentHeight: number | null,
) {
  // An empty card gives its lane back to the chat.
  if (!card || !cardContentHeight) return null;
  const top = card.y + cardContentHeight + THREAD_DETAILS_CARD_GAP;
  const maxHeight = card.y + card.height - top;
  if (maxHeight < MIN_RAIL_TIP_HEIGHT) return null;
  return { top, right: card.right, width: card.width, maxHeight };
}

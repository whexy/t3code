import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";
import { NetworkIcon } from "lucide-react";

import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";

export const SUPER_THREAD_SURFACE_TITLE = msg("Super thread");

export function SuperThreadSurfaceIcon() {
  return <NetworkIcon className="size-3 shrink-0" />;
}

export function openSuperThreadPanel(threadRef: ScopedThreadRef) {
  useRightPanelStore.getState().open(threadRef, "super-thread");
}

export function toggleSuperThreadPanel(threadRef: ScopedThreadRef) {
  const { byThreadKey, open, close } = useRightPanelStore.getState();
  const { isOpen, surfaces, activeSurfaceId } = selectThreadRightPanelState(byThreadKey, threadRef);
  const showing =
    surfaces.find((surface) => surface.id === activeSurfaceId)?.kind === "super-thread";
  if (isOpen && showing) return close(threadRef);
  open(threadRef, "super-thread");
}

import { useGT, useMessages } from "gt-react";

import { MenuItem, MenuItemLabel, MenuShortcut } from "../components/ui/menu";
import { RexIcon } from "./RexIcon";
import type { RexOpenIn } from "./useRexOpenIn";

/** What the picker's primary button shows while Rex leads it. */
export const REX_PRIMARY = { label: "Rex", Icon: RexIcon, kind: "brand" } as const;

/** Rex's row in Open in…: like an editor's, choosing it makes it the primary button's target. */
export function RexOpenInItem({
  rex,
  shortcutLabel,
}: {
  rex: RexOpenIn;
  /** Shown while Rex leads the picker, as the preferred editor's row shows it. */
  shortcutLabel: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { entry } = rex;
  if (entry.kind === "hidden") return null;
  return (
    <MenuItem disabled={entry.kind === "disabled"} onClick={() => rex.setPreferred(true)}>
      <RexIcon aria-hidden="true" />
      <MenuItemLabel>
        {entry.kind === "disabled" ? gt`Rex: ${{ reason: m(entry.reason) }}` : "Rex"}
      </MenuItemLabel>
      {shortcutLabel !== null && <MenuShortcut>{shortcutLabel}</MenuShortcut>}
    </MenuItem>
  );
}

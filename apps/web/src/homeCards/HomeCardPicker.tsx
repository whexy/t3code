import type { HomeCardOption } from "@t3tools/client-runtime/home-cards";
import { foldSearchText } from "@t3tools/shared/path";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { Button } from "../components/ui/button";
import { CheckboxMark } from "../components/ui/checkbox";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../components/ui/combobox";

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** Ticks discovered entries on and off. The list stays open and filtered between ticks. */
export function HomeCardPicker({
  label,
  searchPlaceholder,
  options,
  chosen: saved,
  onChange,
  empty,
  disabled = false,
}: {
  readonly label: string;
  readonly searchPlaceholder: string;
  readonly options: readonly HomeCardOption[];
  readonly chosen: readonly string[];
  readonly onChange: (chosen: readonly string[]) => void;
  /** Why the list has nothing in it. */
  readonly empty: ReactNode;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  // Each save replaces the whole list, so a tick made before the last save returns must build on it.
  const [pending, setPending] = useState<readonly string[] | null>(null);
  if (pending !== null && sameIds(pending, saved)) setPending(null);
  const chosen = pending ?? saved;
  const byId = new Map(options.map((option) => [option.id, option]));
  return (
    <Combobox
      multiple
      items={[...byId.keys()]}
      itemToStringLabel={(id: string) => byId.get(id)?.label ?? id}
      filter={(id: string, query) => {
        const option = byId.get(id);
        // Every word must match, so "media plex" finds plex in the media namespace.
        const text = foldSearchText(`${option?.label ?? id} ${option?.group ?? ""}`);
        return foldSearchText(query)
          .split(/\s+/)
          .every((word) => text.includes(word));
      }}
      value={[...chosen]}
      onOpenChange={(open) => {
        // Drops ticks whose save failed.
        if (open) setPending(null);
      }}
      onValueChange={(next) => {
        setPending(next);
        onChange(next);
      }}
      onInputValueChange={(_query, details) => {
        // Base UI clears the search after each tick; keep it to tick several matches.
        if (details.reason === "input-clear" && details.isItemPress) details.cancel();
      }}
      disabled={disabled}
    >
      <ComboboxTrigger
        ref={triggerRef}
        render={
          <Button
            variant="outline"
            size="sm"
            className="w-full justify-between sm:w-40"
            aria-label={gt`${{ label }}: ${{ count: chosen.length }} selected`}
          />
        }
      >
        {gt`${{ count: chosen.length }} selected`}
        <ChevronDownIcon aria-hidden />
      </ComboboxTrigger>
      <ComboboxPopup
        aria-label={label}
        align="end"
        anchor={triggerRef}
        className="w-[min(22rem,var(--available-width))]"
      >
        <ComboboxSearchInput placeholder={searchPlaceholder} />
        <ComboboxEmpty>{options.length === 0 ? empty : gt`No matches.`}</ComboboxEmpty>
        <ComboboxList>
          {(id: string) => {
            const option = byId.get(id);
            return (
              <ComboboxItem key={id} value={id} selectedFill={false}>
                <CheckboxMark checked={chosen.includes(id)} />
                <span dir="ltr" className="min-w-0 truncate">
                  {option?.label ?? id}
                </span>
                <span className="ms-auto flex min-w-0 shrink-0 gap-2 text-xs text-muted-foreground">
                  {option?.group ? <bdi>{option.group}</bdi> : null}
                  {option?.found === false ? (
                    <span className="text-warning-foreground">{gt`Not found`}</span>
                  ) : null}
                </span>
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

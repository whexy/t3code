import {
  DndContext,
  type DragMoveEvent,
  DragOverlay,
  type DragStartEvent,
  useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  type BottomBarLane,
  type BottomBarLayout,
  isDefaultBottomBar,
  moveBottomBarItem,
} from "@t3tools/client-runtime/bottom-bar";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { SidebarPointerSensor } from "../components/Sidebar.pointer";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Switch } from "../components/ui/switch";
import { updateClientSettings, useClientSettings } from "../hooks/useSettings";
import { cn } from "../lib/utils";
import {
  BottomBarItemFace,
  BottomBarItemIcon,
  type BottomBarReadings,
  useBottomBarItemName,
  useBottomBarReadings,
} from "./bottomBarItems";
import { BOTTOM_BAR_FILLED_CLASS_NAME } from "./HomeCards";
import { AiQuotaSettingsSection } from "./HomeCardsSettings";

// The settings page has no thread, so its bar shows an example.
const SAMPLE_SPEED = { tokensPerSecond: 42, outputTokens: 4200, modelTimeMs: 100_000, waitMs: 0 };

export function BottomBarSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useClientSettings();
  return (
    <SettingsPageContainer>
      <SettingsSection
        {...searchableSetting("bottom-bar")}
        headerAction={
          isDefaultBottomBar(settings) ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset bottom bar to default`}
              onClick={() =>
                updateClientSettings({
                  bottomBarLayout: DEFAULT_UNIFIED_SETTINGS.bottomBarLayout,
                  bottomBarFilled: DEFAULT_UNIFIED_SETTINGS.bottomBarFilled,
                })
              }
            />
          )
        }
      >
        <LayoutEditor filled={settings.bottomBarFilled} />
        <SettingsRow
          {...searchableSetting("bottom-bar-background")}
          control={
            <Switch
              checked={settings.bottomBarFilled}
              onCheckedChange={(checked) =>
                updateClientSettings({ bottomBarFilled: Boolean(checked) })
              }
              aria-label={gt`Bar background`}
            />
          }
        />
      </SettingsSection>
      <AiQuotaSettingsSection />
    </SettingsPageContainer>
  );
}

interface DropTarget {
  readonly lane: BottomBarLane;
  /** The item it lands in front of; null is the end of the lane. */
  readonly before: string | null;
}
interface Drag {
  readonly item: string;
  readonly target: DropTarget | null;
}
interface Point {
  readonly x: number;
  readonly y: number;
}
interface Geometry {
  readonly root: HTMLElement;
  readonly rootRect: DOMRect;
  readonly lanes: readonly { readonly lane: BottomBarLane; readonly rect: DOMRect }[];
  readonly items: readonly {
    readonly item: string;
    readonly lane: BottomBarLane;
    readonly rect: DOMRect;
  }[];
}

function measure(root: HTMLElement): Geometry {
  const lanes = [...root.querySelectorAll<HTMLElement>("[data-bar-lane]")].map((element) => ({
    element,
    lane: element.dataset.barLane as BottomBarLane,
    rect: element.getBoundingClientRect(),
  }));
  return {
    root,
    rootRect: root.getBoundingClientRect(),
    lanes,
    items: lanes.flatMap(({ element, lane }) =>
      [...element.querySelectorAll<HTMLElement>("[data-bar-item]")].map((child) => ({
        item: child.dataset.barItem ?? "",
        lane,
        rect: child.getBoundingClientRect(),
      })),
    ),
  };
}

const SLACK = 8;

function dropTargetAt(geometry: Geometry, item: string, pointer: Point): DropTarget | null {
  // The page can scroll during the drag, so the pointer moves back to where the rects were measured.
  const now = geometry.root.getBoundingClientRect();
  const x = pointer.x - now.left + geometry.rootRect.left;
  const y = pointer.y - now.top + geometry.rootRect.top;
  const hit = geometry.lanes.find(
    ({ rect }) =>
      x >= rect.left - SLACK &&
      x <= rect.right + SLACK &&
      y >= rect.top - SLACK &&
      y <= rect.bottom + SLACK,
  );
  if (!hit) return null;
  const next = geometry.items.find(
    (candidate) =>
      candidate.lane === hit.lane &&
      candidate.item !== item &&
      candidate.rect.bottom >= y &&
      (candidate.rect.top > y || candidate.rect.left + candidate.rect.width / 2 > x),
  );
  return { lane: hit.lane, before: next?.item ?? null };
}

function LayoutEditor({ filled }: { readonly filled: boolean }) {
  const gt = useGT();
  const nameOf = useBottomBarItemName();
  const readings = useBottomBarReadings(SAMPLE_SPEED);
  const { layout, hasQuota } = readings;
  const visible = (lane: BottomBarLane) =>
    layout[lane].filter((item) => hasQuota || item === "speed");

  // Nothing moves while dragging: a mark shows the drop spot, measured once when the drag starts.
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const geometryRef = useRef<Geometry | null>(null);
  const pointerRef = useRef<Point | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const refocusRef = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const updateDrag = (next: Drag | null) => {
    dragRef.current = next;
    setDrag(next);
  };
  const sensors = useSensors(
    useSensor(SidebarPointerSensor, {
      distance: 4,
      touchNone: true,
      onAttach: () => {},
      onFinish: () => {},
      onMove: (point) => {
        pointerRef.current = point;
        return false;
      },
      // A quick release can come before dnd-kit reports the last move, so the drop aims at this point.
      onDrop: (point) => {
        pointerRef.current = point;
        return false;
      },
    }),
  );

  const laneNames: Record<BottomBarLane, string> = {
    left: gt({ context: "side of a bar" })`Left`,
    right: gt({ context: "side of a bar" })`Right`,
    hidden: gt({ context: "bar items that are not shown" })`Hidden`,
  };
  const save = (next: BottomBarLayout) => updateClientSettings({ bottomBarLayout: next });
  const move = (item: string, { lane, before }: DropTarget) => {
    save(moveBottomBarItem(layout, item, lane, before));
    setAnnouncement(gt`${{ item: nameOf(item, readings) }} moved to ${{ lane: laneNames[lane] }}`);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An item moved by keyboard remounts in its new lane and would lose focus
  useLayoutEffect(() => {
    const item = refocusRef.current;
    if (item === null) return;
    refocusRef.current = null;
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-bar-item="${CSS.escape(item)}"]`)
      ?.focus({ preventScroll: true });
  });

  const moveWithKey = (item: string, lane: BottomBarLane, event: ReactKeyboardEvent) => {
    const items = visible(lane);
    const index = items.indexOf(item);
    let target: DropTarget | null = null;
    switch (event.key) {
      case "ArrowLeft":
        if (index > 0) target = { lane, before: items[index - 1]! };
        else if (lane === "right") target = { lane: "left", before: null };
        break;
      case "ArrowRight":
        if (index < items.length - 1) target = { lane, before: items[index + 2] ?? null };
        else if (lane === "left") target = { lane: "right", before: visible("right")[0] ?? null };
        break;
      case "ArrowDown":
        if (lane !== "hidden") target = { lane: "hidden", before: null };
        break;
      case "ArrowUp":
        if (lane === "hidden") target = { lane: "left", before: null };
        break;
      default:
        return;
    }
    event.preventDefault();
    if (target === null) return;
    refocusRef.current = item;
    move(item, target);
  };

  const endDrag = () => {
    geometryRef.current = null;
    pointerRef.current = null;
    updateDrag(null);
  };
  const lane = (name: BottomBarLane, className: string) => (
    <Lane
      name={name}
      label={laneNames[name]}
      items={visible(name)}
      drag={drag}
      readings={readings}
      className={className}
      onKeyMove={moveWithKey}
    />
  );

  return (
    <DndContext
      sensors={sensors}
      autoScroll={false}
      accessibility={{
        screenReaderInstructions: {
          draggable: gt`Use the arrow keys to move this item: left and right along the bar, down to hide it, up to show it.`,
        },
        // The live region below announces the result instead.
        announcements: {
          onDragStart: () => undefined,
          onDragOver: () => undefined,
          onDragEnd: () => undefined,
          onDragCancel: () => undefined,
        },
      }}
      onDragStart={({ active }: DragStartEvent) => {
        geometryRef.current = rootRef.current ? measure(rootRef.current) : null;
        updateDrag({ item: String(active.id), target: null });
      }}
      onDragMove={({ active }: DragMoveEvent) => {
        const geometry = geometryRef.current;
        const pointer = pointerRef.current;
        if (geometry === null || pointer === null) return;
        const item = String(active.id);
        const target = dropTargetAt(geometry, item, pointer);
        const current = dragRef.current?.target;
        if (current?.lane === target?.lane && current?.before === target?.before) return;
        updateDrag({ item, target });
      }}
      onDragEnd={() => {
        const current = dragRef.current;
        const geometry = geometryRef.current;
        const pointer = pointerRef.current;
        if (current !== null) {
          const target =
            geometry && pointer ? dropTargetAt(geometry, current.item, pointer) : current.target;
          if (target !== null) move(current.item, target);
        }
        endDrag();
      }}
      onDragCancel={endDrag}
    >
      <div ref={rootRef} className="flex flex-col gap-3 p-4">
        <div aria-live="polite" className="sr-only">
          {announcement}
        </div>
        <div className="flex flex-col gap-1.5">
          <div aria-hidden className="h-14 rounded-xl border border-border bg-background" />
          <div
            className={cn(
              "flex min-h-8 items-stretch gap-4 px-2 py-0.5",
              filled && BOTTOM_BAR_FILLED_CLASS_NAME,
            )}
          >
            {lane("left", "flex-1")}
            {lane("right", "flex-1 justify-end")}
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{laneNames.hidden}</span>
          {lane("hidden", "min-h-10 rounded-lg border border-dashed border-border px-2 py-1.5")}
        </div>
      </div>
      {createPortal(
        <DragOverlay className="pointer-events-none" dropAnimation={null} zIndex={100}>
          {drag ? (
            <span className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs shadow-md [&_svg]:size-3.5">
              <BottomBarItemIcon item={drag.item} />
              {nameOf(drag.item, readings)}
            </span>
          ) : null}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}

function Lane({
  name,
  label,
  items,
  drag,
  readings,
  className,
  onKeyMove,
}: {
  readonly name: BottomBarLane;
  readonly label: string;
  readonly items: readonly string[];
  readonly drag: Drag | null;
  readonly readings: BottomBarReadings;
  readonly className: string;
  readonly onKeyMove: (item: string, lane: BottomBarLane, event: ReactKeyboardEvent) => void;
}) {
  const target = drag?.target?.lane === name ? drag.target : null;
  // Negative margins cancel the gap, so the mark does not push items aside.
  const mark = (
    <span key="mark" aria-hidden className="-mx-[3px] h-5 w-0.5 shrink-0 rounded-full bg-primary" />
  );
  const nodes: ReactNode[] = items.flatMap((item) => [
    ...(target?.before === item ? [mark] : []),
    <DraggableItem
      key={item}
      item={item}
      lane={name}
      dragging={drag?.item === item}
      readings={readings}
      onKeyMove={onKeyMove}
    />,
  ]);
  return (
    <div
      role="group"
      aria-label={label}
      data-bar-lane={name}
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-1",
        drag !== null && "rounded-md ring-1 ring-border ring-inset",
        target !== null && "bg-accent/50 ring-ring/50",
        className,
      )}
    >
      {nodes}
      {target !== null && target.before === null ? mark : null}
    </div>
  );
}

function DraggableItem({
  item,
  lane,
  dragging,
  readings,
  onKeyMove,
}: {
  readonly item: string;
  readonly lane: BottomBarLane;
  readonly dragging: boolean;
  readonly readings: BottomBarReadings;
  readonly onKeyMove: (item: string, lane: BottomBarLane, event: ReactKeyboardEvent) => void;
}) {
  const gt = useGT();
  const name = useBottomBarItemName()(item, readings);
  const { attributes, listeners, setNodeRef } = useDraggable({ id: item });
  const chip = (
    <span
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      data-bar-item={item}
      aria-label={gt`Move ${{ item: name }}`}
      onKeyDown={(event) => onKeyMove(item, lane, event)}
      className={cn(
        "inline-flex h-7 cursor-grab touch-none items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-none select-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:cursor-grabbing [&_svg]:size-3.5",
        dragging && "opacity-40",
      )}
    >
      {lane === "hidden" ? (
        <>
          <BottomBarItemIcon item={item} />
          {name}
        </>
      ) : (
        <BottomBarItemFace item={item} readings={readings} />
      )}
    </span>
  );
  return lane === "hidden" ? chip : <SharedTooltipTrigger render={chip} label={name} />;
}

/** 썸네일 목록: 사이드바(한 줄)와 페이지 정리 화면(격자)에서 같이 쓴다. 끌어서 순서를 바꾼다. */
import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type MouseEvent, memo, useEffect, useRef, useState } from "react";
import { config } from "../config";
import { api, displaySize, type Page } from "../lib/api";
import { ItemsView } from "./MarkLayer";

export function thumbUrl(p: Page) {
  const dpr = window.devicePixelRatio || 1;
  return api.pageUrl(p, Math.round((config.thumbSize * dpr * 100) / Math.max(p.w, p.h)) / 100);
}

function fit(p: Page, box: number) {
  const [w, h] = displaySize(p);
  const s = box / Math.max(w, h);
  return { width: Math.round(w * s), height: Math.round(h * s) };
}

interface ThumbProps {
  page: Page;
  row: number;
  box: number;
  selected: boolean;
  current: boolean;
  dropBefore: boolean;
  onPointer: (row: number, e: MouseEvent) => void;
  onOpen: (row: number) => void;
  onMenu: (row: number, e: MouseEvent) => void;
}

const Thumb = memo(function Thumb({ page, row, box, selected, current, dropBefore, onPointer, onOpen, onMenu }: ThumbProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: page.id });
  return (
    <div
      ref={setNodeRef}
      data-row={row}
      className={`thumb${selected ? " selected" : ""}${current ? " current" : ""}${isDragging ? " dragging" : ""}${dropBefore ? " drop-before" : ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition, width: box + 24 }}
      onClick={(e) => onPointer(row, e)}
      onDoubleClick={() => onOpen(row)}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(row, e);
      }}
      aria-selected={selected}
      {...attributes}
      role="option"
      {...listeners}
    >
      <div className="thumb-box" style={{ height: box }}>
        <div className="thumb-frame" style={fit(page, box)}>
          <img src={thumbUrl(page)} alt="" loading="lazy" draggable={false} />
          <ItemsView page={page} px={box / Math.max(page.w, page.h)} />
        </div>
      </div>
      <span className="thumb-num">{row + 1}</span>
    </div>
  );
});

export interface ThumbnailsProps {
  pages: Page[];
  box: number;
  layout: "list" | "grid";
  selected: ReadonlySet<string>;
  current: number;
  dropRow: number | null;
  onPointer: (row: number, e: MouseEvent) => void;
  onOpen: (row: number) => void;
  onMenu: (row: number, e: MouseEvent) => void;
  onReorder: (ids: string[], overId: string) => void;
}

export function Thumbnails({ pages, box, layout, selected, current, dropRow, onPointer, onOpen, onMenu, onReorder }: ThumbnailsProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [dragging, setDragging] = useState<{ page: Page; count: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  // 뷰어에서 페이지를 넘기면 목록도 따라간다
  useEffect(() => {
    ref.current?.querySelector(`[data-row="${current}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const start = (e: DragStartEvent) => {
    const page = pages.find((p) => p.id === e.active.id);
    if (page) setDragging({ page, count: selected.has(page.id) ? selected.size : 1 });
  };
  const end = (e: DragEndEvent) => {
    setDragging(null);
    if (!e.over || e.active.id === e.over.id) return;
    const id = String(e.active.id);
    const ids = selected.has(id) ? pages.filter((p) => selected.has(p.id)).map((p) => p.id) : [id];
    onReorder(ids, String(e.over.id));
  };

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={start} onDragEnd={end} onDragCancel={() => setDragging(null)}>
      <SortableContext items={pages.map((p) => p.id)} strategy={rectSortingStrategy}>
        <div ref={ref} className={`thumbs thumbs-${layout}`} role="listbox" aria-multiselectable>
          {pages.map((p, i) => (
            <Thumb
              key={p.id}
              page={p}
              row={i}
              box={box}
              selected={selected.has(p.id)}
              current={i === current}
              dropBefore={dropRow === i}
              onPointer={onPointer}
              onOpen={onOpen}
              onMenu={onMenu}
            />
          ))}
          {dropRow === pages.length && <div className="drop-end" />}
        </div>
      </SortableContext>
      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className="thumb drag-overlay" style={{ width: box + 24 }}>
            <div className="thumb-box" style={{ height: box }}>
              <div className="thumb-frame" style={fit(dragging.page, box)}>
                <img src={thumbUrl(dragging.page)} alt="" draggable={false} />
              </div>
            </div>
            {dragging.count > 1 && <span className="drag-count">{dragging.count}</span>}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

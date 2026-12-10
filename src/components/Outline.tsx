/** 옆줄의 목차. 누르면 그 쪽으로 가고, 오른쪽 클릭 · 끌어 놓기 · F2 · Delete 로 고친다.
    고친 결과는 onChange 로 넘겨 쪽 편집과 같은 되돌리기 기록에 쌓인다. */
import { DndContext, type DragMoveEvent, DragOverlay, PointerSensor, useDraggable, useDroppable, useSensor, useSensors } from "@dnd-kit/core";
import { ChevronRight, CornerDownRight, Crosshair, IndentDecrease, IndentIncrease, Pencil, Trash2 } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type Ref, memo, useImperativeHandle, useMemo, useRef, useState } from "react";
import { t } from "../i18n/ko";
import type { Page } from "../lib/api";
import * as O from "../state/outline";
import type { MenuEntry } from "./ui";

export interface OutlineHandle {
  /** 지금 보는 쪽을 고른 항목 다음(없으면 맨 끝)에 넣고 이름 바꾸기를 연다 */
  add(): void;
}

interface Props {
  ref?: Ref<OutlineHandle>;
  outline: O.Mark[];
  pages: Page[];
  current: number;
  onChange: (next: O.Mark[]) => void;
  onGoto: (row: number) => void;
  onMenu: (x: number, y: number, entries: MenuEntry[]) => void;
}

export function Outline({ ref, outline, pages, current, onChange, onGoto, onMenu }: Props) {
  const [sel, setSel] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [drop, setDrop] = useState<{ id: string; where: O.Where } | null>(null);
  const [dragging, setDragging] = useState<O.Mark | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const rowOf = useMemo(() => new Map(pages.map((p, i) => [p.id, i])), [pages]);
  const here = pages[current]?.id ?? null;

  // 접힌 항목의 하위는 건너뛰고 화면에 보이는 줄만
  const rows = useMemo(() => {
    const out: { mark: O.Mark; depth: number }[] = [];
    const walk = (ms: O.Mark[], depth: number) =>
      ms.forEach((m) => {
        out.push({ mark: m, depth });
        if (!collapsed.has(m.id)) walk(m.children, depth + 1);
      });
    walk(outline, 0);
    return out;
  }, [outline, collapsed]);

  const focus = (id: string) => requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-mark="${id}"]`)?.focus());
  const pick = (m: O.Mark | undefined) => {
    if (!m) return;
    setSel(m.id);
    focus(m.id);
  };
  const toggle = (id: string, close?: boolean) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (close ?? !next.has(id)) next.add(id);
      else next.delete(id);
      return next;
    });
  const go = (m: O.Mark) => {
    const row = m.page === null ? undefined : rowOf.get(m.page);
    if (row !== undefined) onGoto(row);
  };

  const add = (parent?: string) => {
    if (!here) return;
    const m: O.Mark = { id: O.newId(), title: t.outline.newTitle(current + 1), page: here, children: [] };
    if (parent) toggle(parent, false);
    onChange(parent ? O.put(outline, parent, "inside", m) : O.put(outline, sel && O.locate(outline, sel) ? sel : null, "after", m));
    setSel(m.id);
    setRenaming(m.id);
  };
  useImperativeHandle(ref, () => ({ add: () => add() }));

  const rename = (id: string, title: string | null) => {
    setRenaming(null);
    focus(id);
    const at = O.locate(outline, id);
    const next = title?.trim();
    if (at && next && next !== at.list[at.i].title) onChange(O.update(outline, id, (m) => ({ ...m, title: next })));
  };
  const remove = (id: string) => {
    const i = rows.findIndex((r) => r.mark.id === id);
    onChange(O.remove(outline, id));
    // 다음 줄(지운 항목의 하위가 아닌)로 고름을 옮긴다
    const next = rows.slice(i + 1).find((r) => r.depth <= rows[i].depth) ?? rows[i - 1];
    if (next) pick(next.mark);
    else setSel(null);
  };

  const menuFor = (m: O.Mark): MenuEntry[] => {
    const at = O.locate(outline, m.id);
    const a = t.outline;
    return [
      { label: a.addChild, icon: CornerDownRight, disabled: !here, onSelect: () => add(m.id) },
      { label: a.retarget, icon: Crosshair, disabled: !here || m.page === here, onSelect: () => onChange(O.update(outline, m.id, (x) => ({ ...x, page: here }))) },
      { label: a.rename, icon: Pencil, hint: "F2", onSelect: () => setRenaming(m.id) },
      "-",
      { label: a.indent, icon: IndentIncrease, disabled: !at || at.i === 0, onSelect: () => onChange(O.indent(outline, m.id)) },
      { label: a.outdent, icon: IndentDecrease, disabled: !at?.parent, onSelect: () => onChange(O.outdent(outline, m.id)) },
      "-",
      { label: a.remove, icon: Trash2, hint: "Del", danger: true, onSelect: () => remove(m.id) },
    ];
  };

  // 목차 안에서 쓰는 키는 여기서 끝낸다 (쪽 삭제 · 쪽 넘기기로 새지 않게)
  const onKey = (e: KeyboardEvent) => {
    if (renaming || e.ctrlKey || e.altKey || e.metaKey) return;
    const i = rows.findIndex((r) => r.mark.id === sel);
    const m = rows[i]?.mark;
    const keys: Record<string, () => void> = {
      ArrowDown: () => pick(rows[Math.min(rows.length - 1, i + 1)]?.mark),
      ArrowUp: () => pick(rows[Math.max(0, i - 1)]?.mark),
      ArrowRight: () => m && toggle(m.id, false),
      ArrowLeft: () => m && toggle(m.id, true),
      Enter: () => m && go(m),
      F2: () => m && setRenaming(m.id),
      Delete: () => m && remove(m.id),
    };
    const fn = keys[e.key];
    if (!fn) return;
    e.preventDefault();
    e.stopPropagation();
    fn();
  };

  // 줄 위쪽 3할은 앞, 아래쪽 3할은 뒤, 가운데는 하위로
  const onDragMove = (e: DragMoveEvent) => {
    const { over, active, activatorEvent, delta } = e;
    if (!over || over.id === active.id) return setDrop(null);
    const y = (activatorEvent as PointerEvent).clientY + delta.y;
    const f = (y - over.rect.top) / over.rect.height;
    setDrop({ id: String(over.id), where: f < 0.3 ? "before" : f > 0.7 ? "after" : "inside" });
  };
  const onDragEnd = () => {
    if (dragging && drop) {
      if (drop.where === "inside") toggle(drop.id, false);
      onChange(O.move(outline, dragging.id, drop.id, drop.where));
    }
    setDragging(null);
    setDrop(null);
  };

  if (!outline.length) {
    return (
      <div className="outline-empty">
        <p>{t.outline.empty}</p>
        <p className="hint">{t.outline.emptyHint}</p>
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      onDragStart={(e) => setDragging(rows.find((r) => r.mark.id === e.active.id)?.mark ?? null)}
      onDragMove={onDragMove}
      onDragEnd={onDragEnd}
      onDragCancel={() => (setDragging(null), setDrop(null))}
    >
      <div ref={box} className="outline" role="tree" aria-label={t.sidebar.outline} onKeyDown={onKey}>
        {rows.map(({ mark, depth }, i) => (
          <MarkRow
            key={mark.id}
            mark={mark}
            depth={depth}
            row={mark.page === null ? undefined : rowOf.get(mark.page)}
            selected={mark.id === sel}
            focusable={mark.id === sel || (!sel && i === 0)}
            here={mark.page !== null && mark.page === here}
            open={!collapsed.has(mark.id)}
            renaming={mark.id === renaming}
            drop={drop?.id === mark.id ? drop.where : null}
            dragging={dragging?.id === mark.id}
            onPick={(m) => (setSel(m.id), go(m))}
            onToggle={toggle}
            onRename={rename}
            onStartRename={setRenaming}
            onMenu={(m, e) => (setSel(m.id), onMenu(e.clientX, e.clientY, menuFor(m)))}
          />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>{dragging && <div className="mark-row drag-overlay">{dragging.title}</div>}</DragOverlay>
    </DndContext>
  );
}

interface RowProps {
  mark: O.Mark;
  depth: number;
  /** 가리키는 쪽의 지금 위치. 지운 쪽이면 undefined */
  row: number | undefined;
  selected: boolean;
  focusable: boolean;
  here: boolean;
  open: boolean;
  renaming: boolean;
  drop: O.Where | null;
  dragging: boolean;
  onPick: (m: O.Mark) => void;
  onToggle: (id: string) => void;
  onRename: (id: string, title: string | null) => void;
  onStartRename: (id: string) => void;
  onMenu: (m: O.Mark, e: MouseEvent) => void;
}

const MarkRow = memo(function MarkRow(p: RowProps) {
  const { mark, row } = p;
  const drag = useDraggable({ id: mark.id, disabled: p.renaming });
  const target = useDroppable({ id: mark.id });
  const gone = mark.page !== null && row === undefined;
  const cls = ["mark-row", p.selected && "selected", p.here && "here", gone && "gone", p.dragging && "dragging", p.drop && `drop-${p.drop}`];
  return (
    <div
      ref={(el) => {
        drag.setNodeRef(el);
        target.setNodeRef(el);
      }}
      data-mark={mark.id}
      role="treeitem"
      aria-level={p.depth + 1}
      aria-selected={p.selected}
      aria-expanded={mark.children.length ? p.open : undefined}
      tabIndex={p.focusable ? 0 : -1}
      className={cls.filter(Boolean).join(" ")}
      style={{ paddingLeft: 4 + p.depth * 14 }}
      onClick={() => p.onPick(mark)}
      onDoubleClick={() => p.onStartRename(mark.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        p.onMenu(mark, e);
      }}
      {...(p.renaming ? {} : drag.listeners)}
    >
      <span
        className={`mark-twist${p.open ? " open" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          if (mark.children.length) p.onToggle(mark.id);
        }}
        aria-hidden
      >
        {mark.children.length > 0 && <ChevronRight className="icon" strokeWidth={2} />}
      </span>
      {p.renaming ? <RenameInput title={mark.title} onDone={(v) => p.onRename(mark.id, v)} /> : <span className="mark-title">{mark.title}</span>}
      <span className="mark-page">{gone ? t.outline.gone : row !== undefined ? row + 1 : ""}</span>
    </div>
  );
});

/** Enter · 바깥 누르기 = 바꾸기, Esc = 그대로 */
function RenameInput({ title, onDone }: { title: string; onDone: (v: string | null) => void }) {
  const cancel = useRef(false);
  return (
    <input
      className="mark-input"
      defaultValue={title}
      aria-label={t.outline.rename}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          cancel.current = true;
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => onDone(cancel.current ? null : e.currentTarget.value)}
    />
  );
}

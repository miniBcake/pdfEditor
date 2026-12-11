/** 문서 = 페이지 목록 + 목차. 모든 편집은 새 묶음을 만들고, 이전 묶음을 쌓아 두어 되돌리기를 한다. */
import type { Page, Rot } from "../lib/api";
import type { Mark } from "./outline";

export interface Snap {
  pages: Page[];
  outline: Mark[];
}

export interface Doc extends Snap {
  past: Snap[];
  future: Snap[];
  dirty: boolean;
}

export const emptyDoc: Doc = { pages: [], outline: [], past: [], future: [], dirty: false };

const snap = (d: Doc): Snap => ({ pages: d.pages, outline: d.outline });

export function load(pages: Page[], outline: Mark[] = [], dirty = false): Doc {
  return { pages, outline, past: [], future: [], dirty };
}

export function commit(doc: Doc, pages: Page[], outline = doc.outline): Doc {
  if (pages === doc.pages && outline === doc.outline) return doc;
  return { pages, outline, past: [...doc.past, snap(doc)], future: [], dirty: true };
}

/** 바로 앞 편집에 이어 붙인다: 색을 끌어 고르는 동안처럼, 되돌리기 한 번에 같이 돌아가야 할 변화 */
export const amend = (doc: Doc, pages: Page[]): Doc => ({ ...doc, pages, future: [], dirty: true });

export function undo(doc: Doc): Doc {
  const prev = doc.past.at(-1);
  if (!prev) return doc;
  return { ...prev, past: doc.past.slice(0, -1), future: [snap(doc), ...doc.future], dirty: true };
}

export function redo(doc: Doc): Doc {
  const [next, ...rest] = doc.future;
  if (!next) return doc;
  return { ...next, past: [...doc.past, snap(doc)], future: rest, dirty: true };
}

/** 저장한 그 모습이면 '저장됨'. 저장하는 동안 더 고쳤으면 그대로 둔다 */
export function markSaved(doc: Doc, saved: Snap = doc): Doc {
  return doc.pages === saved.pages && doc.outline === saved.outline ? { ...doc, dirty: false } : doc;
}

// ── 편집 (순수 함수: 목록과 대상 행 → 새 목록) ──

export function remove(pages: Page[], rows: number[]): Page[] {
  const drop = new Set(rows);
  return pages.filter((_, i) => !drop.has(i));
}

export function update(pages: Page[], id: string, fn: (p: Page) => Page): Page[] {
  return pages.map((p) => (p.id === id ? fn(p) : p));
}

export function rotate(pages: Page[], rows: number[], delta: 90 | 270): Page[] {
  const set = new Set(rows);
  return pages.map((p, i) => (set.has(i) ? { ...p, rot: ((p.rot + delta) % 360) as Rot } : p));
}

export type MoveTo = "front" | "up" | "down" | "back";

/** 대상 행들을 한 덩어리로 옮긴다. 옮긴 뒤 그 덩어리의 시작 위치도 돌려준다. */
export function move(pages: Page[], rows: number[], where: MoveTo): { pages: Page[]; at: number } {
  const sorted = [...rows].sort((a, b) => a - b);
  const set = new Set(sorted);
  const moving = sorted.map((r) => pages[r]);
  const rest = pages.filter((_, i) => !set.has(i));
  const at = {
    front: 0,
    back: rest.length,
    up: Math.max(0, sorted[0] - 1),
    down: Math.min(rest.length, sorted[0] + 1),
  }[where];
  return { pages: [...rest.slice(0, at), ...moving, ...rest.slice(at)], at };
}

export function insert(pages: Page[], at: number, added: Page[]): Page[] {
  return [...pages.slice(0, at), ...added, ...pages.slice(at)];
}

/** 끌어서 놓기: from 행들을 to 행(옮기기 전 목록 기준) 자리로 */
export function reorder(pages: Page[], ids: string[], overId: string): Page[] {
  const set = new Set(ids);
  const moving = pages.filter((p) => set.has(p.id));
  const rest = pages.filter((p) => !set.has(p.id));
  const overIndex = pages.findIndex((p) => p.id === overId);
  const firstIndex = pages.findIndex((p) => set.has(p.id));
  let at = rest.findIndex((p) => p.id === overId);
  if (at === -1) return pages;
  if (overIndex > firstIndex) at += 1; // 뒤로 끌면 놓은 페이지 다음 자리
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

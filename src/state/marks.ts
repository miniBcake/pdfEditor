/** 쪽에 덧붙인 것의 자리 계산과 편집. 저장하는 자리는 모두 '편집기에서 돌리기 전 쪽' 에 대한 비율이다. */
import type { Color, FieldKind, Item, Page, Rect, Rot } from "../lib/api";

export type Tool = "select" | "highlight" | "note" | "text" | "sign" | "form" | "edit";

/** 도구 줄에서 고른 색 · 크기 · 글꼴 · 칸 종류 */
export interface MarkStyle {
  highlight: Color;
  text: Color;
  size: number;
  /** 글상자 글꼴. 비면 기본 글꼴 */
  font: string;
  /** 내용 고치기 글꼴. 비면 원래 글꼴대로 */
  editFont: string;
  /** 내용 고치기 글자색. null 이면 원래 색대로 */
  editColor: Color | null;
  kind: FieldKind;
}

/** 고른 것: 덧붙인 것(item) 또는 쪽에 원래 있던 그림(image) */
export interface Pick {
  page: string;
  item?: string;
  image?: number;
}

let seq = 0;
export const newItemId = () => `i${++seq}`;

/** 돌리기 전 자리 → 시계 방향으로 rot 도 돌려 본 화면의 자리 */
export function toView([x0, y0, x1, y1]: Rect, rot: Rot): Rect {
  if (rot === 90) return [1 - y1, x0, 1 - y0, x1];
  if (rot === 180) return [1 - x1, 1 - y1, 1 - x0, 1 - y0];
  if (rot === 270) return [y0, 1 - x1, y1, 1 - x0];
  return [x0, y0, x1, y1];
}

export const fromView = (r: Rect, rot: Rot): Rect => toView(r, ((360 - rot) % 360) as Rot);

/** 화면에서 왼쪽 위가 (u, v) 이고 크기가 w × h pt 인 상자. 쪽 밖으로 나가지 않게 당긴다. */
export function boxAt(p: { w: number; h: number }, rot: Rot, u: number, v: number, w: number, h: number): Rect {
  const [pw, ph] = rot % 180 ? [p.h, p.w] : [p.w, p.h];
  const [rw, rh] = [Math.min(1, w / pw), Math.min(1, h / ph)];
  const x = Math.min(1 - rw, Math.max(0, u));
  const y = Math.min(1 - rh, Math.max(0, v));
  return fromView([x, y, x + rw, y + rh], rot);
}

/** 크기는 그대로, 쪽 안에서만 (dx, dy) 만큼 옮긴다 */
export function shift([x0, y0, x1, y1]: Rect, dx: number, dy: number): Rect {
  const x = Math.min(1 - x1, Math.max(-x0, dx));
  const y = Math.min(1 - y1, Math.max(-y0, dy));
  return [x0 + x, y0 + y, x1 + x, y1 + y];
}

/** 끌어 그린 네모에 걸린 글 줄들. 높이는 줄에 맞추고 너비는 네모만큼만 */
export function snap([x0, y0, x1, y1]: Rect, runs: { rect: Rect }[]): Rect[] {
  return runs.flatMap(({ rect: [a, b, c, d] }): Rect[] => {
    const [l, r] = [Math.max(a, x0), Math.min(c, x1)];
    return r > l && Math.min(d, y1) > Math.max(b, y0) ? [[l, b, r, d]] : [];
  });
}

/** 색 고르기 칸(#rrggbb) ↔ PDF 색 (0~1) */
export const toHex = (c: readonly number[]) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;
export const fromHex = (h: string): Color => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Color;

export const putItem = (p: Page, item: Item): Page => {
  const items = p.items ?? [];
  return { ...p, items: items.some((i) => i.id === item.id) ? items.map((i) => (i.id === item.id ? item : i)) : [...items, item] };
};

export const dropItem = (p: Page, id: string): Page => ({ ...p, items: p.items?.filter((i) => i.id !== id) });

export const setField = (p: Page, annot: number, value: string, clear: number[] = []): Page => {
  const fields = { ...p.fields, [annot]: value };
  for (const c of clear) if (c !== annot) delete fields[c];
  return { ...p, fields };
};

/** 원래 있던 주석의, 고친 쪽 안에서의 위치 (앞의 것을 지웠으면 그만큼 당겨진다) */
export const annotNow = (p: Page, annot: number) => annot - (p.drop ?? []).filter((d) => d < annot).length;

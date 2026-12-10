/** 목차: 항목은 쪽을 Page.id 로 가리킨다. 쪽을 지워도 항목은 남고(흐리게), 저장할 때 빠진다. */
import type { Bookmark, Page } from "../lib/api";

export interface Mark {
  id: string;
  title: string;
  /** 가리키는 쪽의 Page.id. 원래 대상 없는 묶음 항목이면 null */
  page: string | null;
  children: Mark[];
}

export type Where = "before" | "after" | "inside";

let seq = 0;
export const newId = () => `m${++seq}`;

/** 파일에서 읽은 목차 → 항목 (그 파일의 쪽 번호를 Page.id 로) */
export function fromFile(src: number, items: Bookmark[]): Mark[] {
  return items.map((b) => ({
    id: newId(),
    title: b.title,
    page: b.index === null ? null : `${src}:${b.index}`,
    children: fromFile(src, b.children),
  }));
}

/** 저장할 쪽 목록에 맞춘 목차. 지운 쪽을 가리키는 항목은 빼고 하위 항목은 한 단계 올려 살린다. 원래 대상 없는 묶음은 그대로 둔다. */
export function forSave(marks: Mark[], pages: Page[]): Bookmark[] {
  const row = new Map<string, number>();
  pages.forEach((p, i) => row.has(p.id) || row.set(p.id, i));
  const walk = (ms: Mark[]): Bookmark[] =>
    ms.flatMap((m) => {
      const children = walk(m.children);
      const index = m.page === null ? undefined : row.get(m.page);
      if (index !== undefined) return [{ title: m.title, index, children }];
      if (m.page === null) return [{ title: m.title, index: null, children }];
      return children;
    });
  return walk(marks);
}

export function locate(ms: Mark[], id: string, parent: Mark | null = null): { list: Mark[]; i: number; parent: Mark | null } | null {
  const i = ms.findIndex((m) => m.id === id);
  if (i >= 0) return { list: ms, i, parent };
  for (const m of ms) {
    const r = locate(m.children, id, m);
    if (r) return r;
  }
  return null;
}

export function update(ms: Mark[], id: string, fn: (m: Mark) => Mark): Mark[] {
  return ms.map((m) => (m.id === id ? fn(m) : { ...m, children: update(m.children, id, fn) }));
}

/** 항목을 (하위째) 뺀다 */
export function remove(ms: Mark[], id: string): Mark[] {
  return ms.flatMap((m) => (m.id === id ? [] : [{ ...m, children: remove(m.children, id) }]));
}

/** target 앞 · 뒤 · 안(맨 끝)에 넣는다. target 이 null 이면 맨 끝 */
export function put(ms: Mark[], target: string | null, where: Where, node: Mark): Mark[] {
  if (target === null) return [...ms, node];
  return ms.flatMap((m) => {
    if (m.id !== target) return [{ ...m, children: put(m.children, target, where, node) }];
    if (where === "inside") return [{ ...m, children: [...m.children, node] }];
    return where === "before" ? [node, m] : [m, node];
  });
}

const contains = (m: Mark, id: string): boolean => m.id === id || m.children.some((c) => contains(c, id));

/** 끌어 놓기. 자기 자신이나 제 하위로는 못 옮긴다 */
export function move(ms: Mark[], id: string, target: string, where: Where): Mark[] {
  const at = locate(ms, id);
  if (!at || contains(at.list[at.i], target)) return ms;
  return put(remove(ms, id), target, where, at.list[at.i]);
}

/** 바로 위 형제의 마지막 하위로 */
export function indent(ms: Mark[], id: string): Mark[] {
  const at = locate(ms, id);
  return at && at.i > 0 ? move(ms, id, at.list[at.i - 1].id, "inside") : ms;
}

/** 부모 바로 다음 형제로 */
export function outdent(ms: Mark[], id: string): Mark[] {
  const at = locate(ms, id);
  return at?.parent ? move(ms, id, at.parent.id, "after") : ms;
}

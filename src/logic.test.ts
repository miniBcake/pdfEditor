import { describe, expect, it } from "vitest";
import type { Page } from "./lib/api";
import { chunk, parseRanges } from "./lib/ranges";
import { commandFor } from "./shortcuts";
import * as H from "./state/history";
import * as O from "./state/outline";

const pages = (n: number): Page[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i}`, src: 1, index: i, rot: 0, w: 595, h: 842 }));
const ids = (ps: Page[]) => ps.map((p) => p.id).join(",");

describe("ranges", () => {
  it("범위를 묶음으로", () => {
    expect(parseRanges("1-3, 5, 8-", 9)).toEqual([[0, 1, 2], [4], [7, 8]]);
    expect(parseRanges("-2", 5)).toEqual([[0, 1]]);
  });
  it("틀린 입력은 거절", () => {
    for (const bad of ["", "0", "4-2", "1-10", "a", "-", "1--2"]) expect(() => parseRanges(bad, 9)).toThrow();
  });
  it("N쪽씩", () => expect(chunk(5, 2)).toEqual([[0, 1], [2, 3], [4]]));
});

describe("history", () => {
  it("되돌리기 · 다시 실행", () => {
    let d = H.load(pages(3));
    d = H.commit(d, H.remove(d.pages, [1]));
    expect(ids(d.pages)).toBe("p0,p2");
    expect(d.dirty).toBe(true);
    d = H.undo(d);
    expect(ids(d.pages)).toBe("p0,p1,p2");
    d = H.redo(d);
    expect(ids(d.pages)).toBe("p0,p2");
  });
  it("회전", () => {
    const r = H.rotate(pages(2), [0], 270);
    expect([r[0].rot, r[1].rot]).toEqual([270, 0]);
    expect(H.rotate(r, [0], 90)[0].rot).toBe(0);
  });
  it("옮기기", () => {
    const ps = pages(5);
    expect(ids(H.move(ps, [2, 3], "front").pages)).toBe("p2,p3,p0,p1,p4");
    expect(ids(H.move(ps, [2, 3], "up").pages)).toBe("p0,p2,p3,p1,p4");
    expect(ids(H.move(ps, [1, 2], "down").pages)).toBe("p0,p3,p1,p2,p4");
    expect(ids(H.move(ps, [0], "back").pages)).toBe("p1,p2,p3,p4,p0");
  });
  it("끌어 놓기", () => {
    const ps = pages(5);
    expect(ids(H.reorder(ps, ["p0"], "p3"))).toBe("p1,p2,p3,p0,p4");
    expect(ids(H.reorder(ps, ["p4"], "p1"))).toBe("p0,p4,p1,p2,p3");
    expect(ids(H.reorder(ps, ["p1", "p2"], "p4"))).toBe("p0,p3,p4,p1,p2");
  });
});

describe("shortcuts", () => {
  const key = (k: string, mods: object = {}) => commandFor({ key: k, target: null, ...mods } as unknown as KeyboardEvent);
  it("Shift 를 구분", () => {
    expect(key("e", { ctrlKey: true })).toBe("extract");
    expect(key("E", { ctrlKey: true, shiftKey: true })).toBe("split");
    expect(key("S", { ctrlKey: true, shiftKey: true })).toBe("saveAs");
    expect(key("+", { ctrlKey: true, shiftKey: true })).toBe("zoomIn");
    expect(key("F3", { shiftKey: true })).toBe("findPrev");
    expect(key("Delete")).toBe("delete");
    expect(key("ㄴ", { ctrlKey: true, code: "KeyS" })).toBe("save");
  });
});

describe("outline", () => {
  const m = (id: string, page: string | null, children: O.Mark[] = []): O.Mark => ({ id, title: id.toUpperCase(), page, children });
  // a(p0) [ b(p1), c(p2) ], d(묶음) [ e(p1) ]
  const tree = () => [m("a", "p0", [m("b", "p1"), m("c", "p2")]), m("d", null, [m("e", "p1")])];
  const shape = (ms: O.Mark[]): string => ms.map((x) => x.id + (x.children.length ? `(${shape(x.children)})` : "")).join(",");

  it("끌어 놓기 · 들여쓰기 · 내어쓰기", () => {
    expect(shape(O.move(tree(), "c", "a", "before"))).toBe("c,a(b),d(e)");
    expect(shape(O.move(tree(), "e", "b", "inside"))).toBe("a(b(e),c),d");
    expect(shape(O.move(tree(), "a", "b", "after"))).toBe("a(b,c),d(e)"); // 제 하위로는 못 옮김
    expect(shape(O.indent(tree(), "c"))).toBe("a(b(c)),d(e)");
    expect(shape(O.indent(tree(), "b"))).toBe("a(b,c),d(e)"); // 위 형제 없음
    expect(shape(O.outdent(tree(), "b"))).toBe("a(c),b,d(e)");
  });

  it("저장: 지운 쪽 항목은 빼고 하위는 살린다, 쪽 번호는 새 순서", () => {
    const kept = [pages(3)[2], pages(3)[0]]; // p1 지움, p2 를 앞으로
    expect(O.forSave(tree(), kept)).toEqual([
      { title: "A", index: 1, children: [{ title: "C", index: 0, children: [] }] },
      // d 는 대상 없는 묶음이라 하위(e, 지운 쪽)가 빠져도 남는다
      { title: "D", index: null, children: [] },
    ]);
    expect(O.forSave([m("x", "p1", [m("y", "p0")])], kept)).toEqual([{ title: "Y", index: 1, children: [] }]);
  });

  it("목차 편집도 되돌리기 기록에", () => {
    let d = H.load(pages(2), tree());
    d = H.commit(d, d.pages, O.remove(d.outline, "a"));
    expect(shape(d.outline)).toBe("d(e)");
    d = H.commit(d, H.remove(d.pages, [0]));
    d = H.undo(H.undo(d));
    expect(shape(d.outline)).toBe("a(b,c),d(e)");
    expect(ids(d.pages)).toBe("p0,p1");
  });
});

import { describe, expect, it } from "vitest";
import { type Page, pagePixels } from "./lib/api";
import { chunk, formatRanges, parseRanges } from "./lib/ranges";
import { commandFor } from "./shortcuts";
import * as H from "./state/history";
import { annotNow, boxAt, fromHex, fromView, setField, shift, snap, toHex, toView } from "./state/marks";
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
  it("고른 쪽을 범위로", () => {
    expect(formatRanges([0, 1, 2, 4])).toBe("1-3, 5");
    expect(parseRanges(formatRanges([3, 7, 8]), 9).flat()).toEqual([3, 7, 8]);
  });
  it("N쪽씩", () => expect(chunk(5, 2)).toEqual([[0, 1], [2, 3], [4]]));
});

describe("marks", () => {
  const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));
  it("회전한 화면의 자리와 원래 자리를 오간다", () => {
    const r: [number, number, number, number] = [0.1, 0.2, 0.3, 0.6];
    near(toView(r, 90), [0.4, 0.1, 0.8, 0.3]); // 시계 방향 90도: 왼쪽 위에 있던 것이 오른쪽 위로
    for (const rot of [0, 90, 180, 270] as const) near(fromView(toView(r, rot), rot), r);
  });
  it("상자는 쪽 안에 놓이고 보이는 크기를 지킨다", () => {
    const p = { w: 600, h: 800 };
    near(toView(boxAt(p, 90, 0.95, 0.5, 80, 60), 90), [0.9, 0.5, 1, 0.6]); // 눕힌 쪽은 800 × 600
    near(shift([0.8, 0.1, 0.9, 0.2], 0.5, -0.5), [0.9, 0, 1, 0.1]);
  });
  it("라디오 단추는 무리에서 하나만 적는다", () => {
    const p = setField(setField(pages(1)[0], 3, "on", [3, 4]), 4, "on", [3, 4]);
    expect(p.fields).toEqual({ 4: "on" });
  });
  it("네모로 끈 형광펜은 글 줄 높이에 맞춘다", () => {
    const runs = [{ rect: [0.1, 0.1, 0.5, 0.2] as const }, { rect: [0.1, 0.3, 0.5, 0.4] as const }].map((r) => ({ rect: [...r.rect] as [number, number, number, number] }));
    expect(snap([0.05, 0.14, 0.4, 0.16], runs)).toEqual([[0.1, 0.1, 0.4, 0.2]]);
    expect(snap([0.6, 0.1, 0.9, 0.5], runs)).toEqual([]);
  });
  it("색 고르기 칸과 PDF 색을 오간다", () => {
    expect(toHex([1, 0.5, 0])).toBe("#ff8000");
    expect(toHex(fromHex("#1a2b3c"))).toBe("#1a2b3c");
  });
  it("지운 주석 뒤의 번호를 당긴다", () => expect(annotNow({ ...pages(1)[0], drop: [1, 5] }, 4)).toBe(3));
});

describe("pagePixels", () => {
  it("쪽을 정수 픽셀로, 엔진이 같은 크기로 그릴 배율과 함께", () => {
    const p = { w: 595.28, h: 841.89, rot: 0 } as Page;
    const { w, h, scale } = pagePixels(p, 0.8868 * 1.25);
    expect([w, h]).toEqual([660, 933]);
    expect(Math.round(p.w * scale)).toBe(w); // 엔진(pdfium-render)은 폭 × 배율을 반올림한다
    expect(pagePixels({ ...p, rot: 90 }, 1).w).toBe(842);
  });
});

describe("history", () => {
  it("이어지는 변화는 되돌리기 한 번에 함께 돌아간다", () => {
    const start = H.load(pages(1));
    let d = H.commit(start, H.rotate(start.pages, [0], 90));
    d = H.amend(d, H.rotate(d.pages, [0], 90));
    expect(d.pages[0].rot).toBe(180);
    expect(H.undo(d).pages).toBe(start.pages);
  });
  it("저장하는 동안 고친 것은 저장 안 됨으로 남는다", () => {
    const before = H.commit(H.load(pages(2)), pages(2));
    const after = H.commit(before, H.remove(before.pages, [0]));
    expect(H.markSaved(before, before).dirty).toBe(false);
    expect(H.markSaved(after, before).dirty).toBe(true);
  });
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

import { describe, expect, it } from "vitest";
import type { Page } from "./lib/api";
import { chunk, parseRanges } from "./lib/ranges";
import { commandFor } from "./shortcuts";
import * as H from "./state/history";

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

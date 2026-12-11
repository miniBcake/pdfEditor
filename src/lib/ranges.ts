import { t } from "../i18n/ko";

/** '1-3, 5, 8-' → 0부터 센 페이지 묶음 목록. 쉼표로 나눈 조각마다 묶음(=파일) 하나. 틀리면 Error(사용자용 문구). */
export function parseRanges(text: string, n: number): number[][] {
  const groups: number[][] = [];
  for (const part of text.replace(/\s/g, "").split(",")) {
    if (!part) continue;
    const m = /^(\d+)$|^(\d*)-(\d*)$/.exec(part);
    if (!m || part === "-") throw new Error(t.ranges.invalid(part));
    const [a, b] = m[1] ? [+m[1], +m[1]] : [m[2] ? +m[2] : 1, m[3] ? +m[3] : n];
    if (!(1 <= a && a <= b && b <= n)) throw new Error(t.ranges.outOfBounds(part, n));
    groups.push(range(a - 1, b));
  }
  if (!groups.length) throw new Error(t.ranges.empty);
  return groups;
}

/** 0부터 센 쪽들 → '1-3, 5' */
export function formatRanges(rows: number[]): string {
  const out: [number, number][] = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (last && last[1] === r - 1) last[1] = r;
    else out.push([r, r]);
  }
  return out.map(([a, b]) => (a === b ? `${a + 1}` : `${a + 1}-${b + 1}`)).join(", ");
}

/** n 쪽을 size 쪽씩 나눈 묶음 */
export function chunk(n: number, size: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < n; i += size) out.push(range(i, Math.min(i + size, n)));
  return out;
}

export function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
}

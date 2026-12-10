/** 페이지 그림 위에 까는 투명한 글자층. 브라우저 기본 선택 · Ctrl+C 복사를 그대로 쓴다.
    글자 위치는 원본 방향 기준이고, 편집기 회전은 층 전체를 CSS 로 돌려 맞춘다. */
import { memo, useEffect, useMemo, useState } from "react";
import { api, type Page, type TextRun } from "../lib/api";

// 문서 하나에 쪽마다 한 번만 읽는다 (src 는 세션마다 새 번호라 섞이지 않는다). 실패는 담아 두지 않아 다음에 다시 읽는다.
const cache = new Map<string, Promise<TextRun[]>>();
const runsOf = (p: Page) => {
  const key = `${p.src}:${p.index}`;
  if (!cache.has(key)) {
    cache.set(key, api.pageText(p).catch(() => (cache.delete(key), [])));
  }
  return cache.get(key)!;
};

/** 닫은 문서의 글자를 버린다 */
export function forgetText(srcs: number[]) {
  for (const key of cache.keys()) if (srcs.includes(Number(key.split(":")[0]))) cache.delete(key);
}

// app.css 의 .text-layer span 글꼴과 같아야 폭이 맞는다
const FONT = "sans-serif";
const MEASURE_PX = 100;
const ctx = document.createElement("canvas").getContext("2d")!;
ctx.font = `${MEASURE_PX}px ${FONT}`;

export const TextLayer = memo(function TextLayer({ page, width, height }: { page: Page; width: number; height: number }) {
  const [runs, setRuns] = useState<TextRun[]>([]);
  useEffect(() => {
    let live = true;
    void runsOf(page).then((r) => live && setRuns(r));
    return () => {
      live = false;
    };
  }, [page.src, page.index]); // eslint-disable-line react-hooks/exhaustive-deps

  // 폭은 배율과 상관없이 글자 비율로 정해지므로 글자마다 한 번만 잰다
  const natural = useMemo(() => runs.map((r) => ctx.measureText(r.text).width / MEASURE_PX), [runs]);

  return (
    <div
      className="text-layer"
      style={{ width, height, transform: `translate(-50%, -50%) rotate(${page.rot}deg)` }}
      aria-hidden={runs.length === 0}
    >
      {/* 조각 = 한 줄 (같은 줄 글자는 엔진이 합쳐 준다). 떠 있는 상자끼리는 복사할 때 그냥 이어 붙으므로
          다음 조각의 가운데가 이 줄 밖이면 <br>, 같은 줄(표의 다른 칸)이면 띄어쓰기를 넣는다. */}
      {runs.map((r, i) => {
        const [x0, y0, x1, y1] = r.rect;
        const [across, along] = r.vertical ? [(x1 - x0) * width, (y1 - y0) * height] : [(y1 - y0) * height, (x1 - x0) * width];
        // 세로 줄은 글자를 세워 쓰므로 한 글자가 한 칸(1em)이다
        const length = r.vertical ? [...r.text].length : natural[i];
        const scale = length > 0 ? along / (length * across) : 1;
        const next = runs[i + 1];
        const mid = next ? (next.rect[1] + next.rect[3]) / 2 : 0;
        const newLine = next && (r.vertical || next.vertical || mid < y0 || mid > y1);
        return [
          <span
            key={i}
            className={r.vertical ? "vertical" : undefined}
            style={{ left: x0 * width, top: y0 * height, fontSize: across, transform: r.vertical ? `scaleY(${scale})` : `scaleX(${scale})` }}
          >
            {next && !newLine ? `${r.text} ` : r.text}
          </span>,
          newLine ? <br key={`b${i}`} /> : null,
        ];
      })}
    </div>
  );
});

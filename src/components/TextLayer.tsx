/** 페이지 그림 위에 까는 투명한 글자층. 브라우저 기본 선택 · Ctrl+C 복사를 그대로 쓴다.
    글자 위치는 원본 방향 기준이고, 편집기 회전은 층 전체를 CSS 로 돌려 맞춘다. */
import { memo, useEffect, useMemo, useState } from "react";
import { api, type Page, type TextRun } from "../lib/api";

// 문서 하나에 쪽마다 한 번만 읽는다 (src 는 세션마다 새 번호라 섞이지 않는다)
const cache = new Map<string, Promise<TextRun[]>>();
const runsOf = (p: Page) => {
  const key = `${p.src}:${p.index}`;
  if (!cache.has(key)) cache.set(key, api.pageText(p).catch(() => []));
  return cache.get(key)!;
};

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
      {runs.map((r, i) => {
        const [x0, y0, x1, y1] = r.rect;
        const size = (y1 - y0) * height;
        const scale = natural[i] > 0 ? ((x1 - x0) * width) / (natural[i] * size) : 1;
        const next = runs[i + 1];
        // 다음 조각이 아래 줄이면 줄바꿈, 같은 줄이면 띄어쓰기를 붙여 복사한 글이 이어지게
        const newLine = !next || next.rect[1] >= y1 - size * 0.3;
        return [
          <span key={i} style={{ left: x0 * width, top: y0 * height, fontSize: size, transform: `scaleX(${scale})` }}>
            {newLine ? r.text : `${r.text} `}
          </span>,
          newLine && next ? <br key={`b${i}`} /> : null,
        ];
      })}
    </div>
  );
});

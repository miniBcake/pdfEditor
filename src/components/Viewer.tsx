/** 연속 스크롤 뷰어. 보이는 페이지(와 앞뒤 몇 장)만 DOM 에 올리고, 고해상도 그림이 오기 전에는 썸네일을 늘려 보여 준다. */
import { type Ref, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { config } from "../config";
import { api, displaySize, pagePixels, type Hit, type Page, type Rect } from "../lib/api";
import { highlightAt, Highlights, type MarkContext, MarkLayer, selectedRects } from "./MarkLayer";
import { TextLayer } from "./TextLayer";
import { thumbUrl } from "./Thumbnails";

export type ZoomMode = "auto" | "width" | "page" | number;

/** 화면 위에서 vy 픽셀 아래가 row 쪽의 frac 높이 */
export interface Place {
  row: number;
  frac: number;
  vy: number;
}

export interface ViewerHandle {
  goto(row: number): void;
  showHit(hit: Hit): void;
  /** 지금 배율에 factor 를 곱한 배율 */
  scaled(factor: number): number;
}

interface Props {
  ref?: Ref<ViewerHandle>;
  /** 보고 있는 곳. 탭이 들고 있어 다른 탭에 갔다 와도 그대로다 (뷰어가 직접 고쳐 쓴다) */
  place: Place;
  marks: MarkContext;
  /** 형광펜 도구로 글자를 끌어 골랐을 때 */
  onHighlight: (rects: Map<string, Rect[]>) => void;
  pages: Page[];
  zoom: ZoomMode;
  hits: Hit[];
  hitIndex: number;
  onZoom: (zoom: number) => void;
  onEffectiveZoom: (zoom: number) => void;
  onCurrent: (row: number) => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function Viewer({ ref, place, marks, onHighlight, pages, zoom, hits, hitIndex, onZoom, onEffectiveZoom, onCurrent }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ w: 0, h: 0, top: 0 });
  const anchor = useRef(place);
  const currentRef = useRef(-1);

  // 새 문서를 열면 바로 PageDown · 방향키가 먹도록 문서 화면에 포커스 (파일 추가는 첫 쪽이 그대로라 건드리지 않는다)
  const firstSrc = pages[0]?.src;
  useEffect(() => {
    if (firstSrc !== undefined) el.current?.focus({ preventScroll: true });
  }, [firstSrc]);

  // 배율: 숫자면 그대로, 맞춤이면 창 크기에서 계산
  const z = useMemo(() => {
    if (typeof zoom === "number") return zoom;
    if (!pages.length || view.w < 50) return 1;
    const sizes = pages.map(displaySize);
    const vw = view.w - 2 * config.pageGap;
    const vh = view.h - 2 * config.pageGap;
    const maxW = Math.max(...sizes.map((s) => s[0])) * config.pxPerPt;
    const maxH = Math.max(...sizes.map((s) => s[1])) * config.pxPerPt;
    const fit = zoom === "page" ? Math.min(vw / maxW, vh / maxH) : vw / maxW;
    return clamp(zoom === "auto" ? Math.min(fit, config.autoMaxZoom) : fit, config.minZoom, config.maxZoom);
  }, [zoom, pages, view.w, view.h]);

  useEffect(() => onEffectiveZoom(z), [z, onEffectiveZoom]);

  // 고해상도 그림은 배율이 멈춘 뒤에 요청한다 (Ctrl+휠 중에 배율마다 그리지 않게)
  const [renderZ, setRenderZ] = useState(z);
  useEffect(() => {
    const id = setTimeout(() => setRenderZ(z), 160);
    return () => clearTimeout(id);
  }, [z]);

  const layout = useMemo(() => {
    const px = z * config.pxPerPt;
    const tops: number[] = [];
    let y = config.pageGap;
    let maxW = 0;
    for (const p of pages) {
      const [w, h] = displaySize(p);
      tops.push(y);
      y += h * px + config.pageGap;
      maxW = Math.max(maxW, w * px);
    }
    return { px, tops, height: y, width: maxW + 2 * config.pageGap };
  }, [pages, z]);

  const rowAt = useCallback(
    (y: number) => {
      const { tops } = layout;
      let lo = 0;
      let hi = tops.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (tops[mid] <= y) lo = mid;
        else hi = mid - 1;
      }
      return Math.max(0, lo);
    },
    [layout],
  );

  const pageHeight = (row: number) => displaySize(pages[row])[1] * layout.px;

  const remember = (vy: number) => {
    const node = el.current;
    if (!node || !pages.length) return;
    const y = node.scrollTop + vy;
    const row = rowAt(y);
    Object.assign(anchor.current, { row, frac: (y - layout.tops[row]) / pageHeight(row), vy });
  };

  const ready = view.w > 0;
  // 배율 · 페이지가 바뀌어도 보고 있던 곳을 그대로 보게
  useLayoutEffect(() => {
    const node = el.current;
    if (!node || !pages.length || !ready) return;
    const { row, frac, vy } = anchor.current;
    const r = Math.min(row, pages.length - 1);
    node.scrollTop = layout.tops[r] + frac * pageHeight(r) - vy;
    remember(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, ready]);

  // 창 크기
  useLayoutEffect(() => {
    const node = el.current!;
    const measure = () => setView((v) => ({ ...v, w: node.clientWidth, h: node.clientHeight }));
    measure(); // 그리기 전에 재어, 다시 연 탭이 보던 자리에서 바로 시작한다
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  const report = () => {
    const node = el.current;
    if (!node || !pages.length) return;
    const row = rowAt(node.scrollTop + node.clientHeight / 3);
    if (row !== currentRef.current) {
      currentRef.current = row;
      onCurrent(row);
    }
  };

  const frame = useRef(0);
  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const node = el.current!;
      setView((v) => ({ ...v, top: node.scrollTop }));
      remember(0);
      report();
    });
  };

  // Ctrl+휠 확대 · 축소: 마우스 아래 지점을 붙잡고. React 의 휠 처리기는 기본 동작을 막을 수 없어 직접 단다.
  const wheelState = useRef({ z, onZoom, remember });
  wheelState.current = { z, onZoom, remember };
  useEffect(() => {
    const node = el.current!;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const s = wheelState.current;
      const vy = e.clientY - node.getBoundingClientRect().top;
      s.remember(vy);
      anchor.current.vy = vy;
      s.onZoom(clamp(s.z * config.zoomStep ** (-e.deltaY / 100), config.minZoom, config.maxZoom));
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);

  // 형광펜 도구: 글자를 끌어 고르고 손을 떼면 칠한다
  const highlighting = marks.tool === "highlight";
  const done = useRef(onHighlight);
  done.current = onHighlight;
  useEffect(() => {
    if (!highlighting) return;
    const up = () => {
      const rects = selectedRects();
      if (!rects.size) return;
      window.getSelection()?.removeAllRanges();
      done.current(rects);
    };
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, [highlighting]);

  // 선택 도구로 형광펜 칠한 곳을 누르면 고른다 (글자 고르기를 막지 않으려고 형광펜은 글자 아래에 깔려 있다)
  const onPageClick = (p: Page, e: React.MouseEvent<HTMLDivElement>) => {
    if (marks.tool !== "select" || (e.target as HTMLElement).closest(".marks")) return;
    if (window.getSelection()?.toString()) return;
    const r = e.currentTarget.getBoundingClientRect();
    const item = highlightAt(p, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    marks.pick(item ? { page: p.id, item } : null);
  };

  useImperativeHandle(
    ref,
    () => ({
      goto(row) {
        const node = el.current;
        if (!node || !pages.length) return;
        const r = clamp(row, 0, pages.length - 1);
        node.scrollTop = layout.tops[r] - config.pageGap;
        currentRef.current = r;
        onCurrent(r);
      },
      showHit({ row, rect }) {
        const node = el.current;
        if (!node) return;
        node.scrollTop = layout.tops[row] + rect[1] * pageHeight(row) - node.clientHeight / 3;
        const [w] = displaySize(pages[row]);
        const left = (layout.width - w * layout.px) / 2 + rect[0] * w * layout.px;
        if (left < node.scrollLeft || left > node.scrollLeft + node.clientWidth - 40) node.scrollLeft = left - 40;
        currentRef.current = row;
        onCurrent(row);
      },
      scaled: (factor) => clamp(z * factor, config.minZoom, config.maxZoom),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout, pages, z, onCurrent],
  );

  // 보이는 범위
  const first = pages.length ? Math.max(0, rowAt(view.top) - config.overscan) : 0;
  const last = pages.length ? Math.min(pages.length - 1, rowAt(view.top + view.h) + config.overscan) : -1;
  const dpr = window.devicePixelRatio || 1;
  /** 화면 픽셀 경계에 맞춘다: 픽셀 사이에 걸치면 브라우저가 그림을 다시 섞어 글자가 번진다 */
  const snap = (v: number) => Math.round(v * dpr) / dpr;

  const hitsByRow = useMemo(() => {
    const m = new Map<number, { rect: Hit["rect"]; now: boolean }[]>();
    hits.forEach((h, i) => m.set(h.row, [...(m.get(h.row) ?? []), { rect: h.rect, now: i === hitIndex }]));
    return m;
  }, [hits, hitIndex]);

  const rows = [];
  for (let i = first; i <= last; i++) {
    const p = pages[i];
    const box = pagePixels(p, layout.px * dpr);
    const [w, h] = [box.w / dpr, box.h / dpr];
    // 확대 · 축소하는 동안은 잠깐 앞 배율의 그림을 늘여 보이고, 멈추면 새 배율로 다시 그린다
    const scale = renderZ === z ? box.scale : pagePixels(p, renderZ * config.pxPerPt * dpr).scale;
    rows.push(
      <div
        key={p.id}
        className="page"
        data-page={p.id}
        data-rot={p.rot}
        onClick={(e) => onPageClick(p, e)}
        style={{ top: snap(layout.tops[i]), left: snap(Math.max(config.pageGap, (Math.max(layout.width, view.w) - w) / 2)), width: w, height: h }}
      >
        <img className="page-low" src={thumbUrl(p)} alt="" draggable={false} />
        <img className="page-high" src={api.pageUrl(p, scale, renderZ === z)} alt="" draggable={false} decoding="async" />
        {hitsByRow.get(i)?.map(({ rect: [x0, y0, x1, y1], now }, k) => (
          <span
            key={k}
            className={`hit${now ? " hit-now" : ""}`}
            style={{ left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` }}
          />
        ))}
        <Highlights page={p} picked={marks.picked?.page === p.id ? marks.picked.item : undefined} />
        <TextLayer page={p} width={p.w * layout.px} height={p.h * layout.px} />
        <MarkLayer page={p} px={layout.px} ctx={marks} />
      </div>,
    );
  }

  return (
    <div ref={el} className="viewer" data-tool={marks.tool ?? undefined} tabIndex={0} onScroll={onScroll} aria-label="문서">
      <div className="viewer-content" style={{ height: layout.height, width: layout.width }}>
        {rows}
      </div>
    </div>
  );
}

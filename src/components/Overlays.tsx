/** 뷰어 위에 뜨는 것들: 페이지 · 배율 막대, 찾기 칸, 알림. */
import {
  ArrowLeftRight,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { config } from "../config";
import { t } from "../i18n/ko";
import { withKey } from "../shortcuts";
import { Divider, IconButton, Menu, type MenuEntry } from "./ui";
import type { ZoomMode } from "./Viewer";

export function ZoomBar({
  current,
  total,
  zoom,
  onGoto,
  onZoom,
  zoomIn,
  zoomOut,
}: {
  current: number;
  total: number;
  zoom: number;
  onGoto: (row: number) => void;
  onZoom: (z: ZoomMode) => void;
  zoomIn: () => void;
  zoomOut: () => void;
}) {
  const a = t.action;
  const [text, setText] = useState(String(current + 1));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => setText(String(current + 1)), [current]);

  const commit = () => {
    const n = Number.parseInt(text, 10);
    if (n >= 1 && n <= total) onGoto(n - 1);
    else setText(String(current + 1));
  };
  const entries: MenuEntry[] = [
    { label: a.zoomAuto, hint: "Ctrl+3", onSelect: () => onZoom("auto") },
    { label: a.fitWidth, hint: "Ctrl+2", onSelect: () => onZoom("width") },
    { label: a.fitPage, hint: "Ctrl+0", onSelect: () => onZoom("page") },
    "-",
    ...config.zoomPresets.map((z) => ({ label: t.zoom.percent(z * 100), hint: z === 1 ? "Ctrl+1" : undefined, onSelect: () => onZoom(z) })),
  ];

  return (
    <div className="floatbar zoombar">
      <IconButton icon={ChevronLeft} label={a.prevPage} onClick={() => onGoto(current - 1)} disabled={current <= 0} />
      <input
        className="page-input"
        value={text}
        inputMode="numeric"
        aria-label="페이지"
        onChange={(e) => setText(e.target.value.replace(/\D/g, ""))}
        onKeyDown={(e) => e.key === "Enter" && (commit(), (e.target as HTMLInputElement).blur())}
        onBlur={commit}
        onFocus={(e) => e.target.select()}
      />
      <span className="page-total">/ {total}</span>
      <IconButton icon={ChevronRight} label={a.nextPage} onClick={() => onGoto(current + 1)} disabled={current >= total - 1} />
      <Divider />
      <IconButton icon={ZoomOut} label={a.zoomOut} title={withKey(a.zoomOut, "zoomOut")} onClick={zoomOut} />
      <button type="button" className="zoom-value" onClick={(e) => setMenu({ x: e.clientX - 60, y: e.currentTarget.getBoundingClientRect().top - 330 })}>
        {t.zoom.percent(Math.round(zoom * 100))}
      </button>
      <IconButton icon={ZoomIn} label={a.zoomIn} title={withKey(a.zoomIn, "zoomIn")} onClick={zoomIn} />
      <Divider />
      <IconButton icon={ArrowLeftRight} label={a.fitWidth} title={withKey(a.fitWidth, "fitWidth")} onClick={() => onZoom("width")} />
      <IconButton icon={ArrowUpDown} label={a.fitPage} title={withKey(a.fitPage, "fitPage")} onClick={() => onZoom("page")} />
      {menu && <Menu {...menu} entries={entries} onClose={() => setMenu(null)} />}
    </div>
  );
}

export function FindBar({
  initial,
  status,
  onSearch,
  onStep,
  onClose,
}: {
  initial: string;
  status: string;
  onSearch: (q: string) => void;
  onStep: (d: 1 | -1) => void;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState(initial);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter") onSearch(q), e.shiftKey ? onStep(-1) : onStep(1);
    else if (e.key === "Escape") onClose();
  };
  return (
    <div className="floatbar findbar" role="search">
      <Search className="icon find-icon" strokeWidth={1.75} aria-hidden />
      <input ref={input} value={q} placeholder={t.find.placeholder} onChange={(e) => setQ(e.target.value)} onKeyDown={key} aria-label={t.action.find} />
      <span className="find-status" aria-live="polite">
        {status}
      </span>
      <IconButton icon={ChevronUp} label={t.action.findPrev} title={withKey(t.action.findPrev, "findPrev")} onClick={() => (onSearch(q), onStep(-1))} />
      <IconButton icon={ChevronDown} label={t.action.findNext} title={withKey(t.action.findNext, "findNext")} onClick={() => (onSearch(q), onStep(1))} />
      <IconButton icon={X} label={t.action.close} onClick={onClose} />
    </div>
  );
}

export function Toast({ text }: { text: string | null }) {
  return (
    <div className={`toast${text ? " show" : ""}`} role="status" aria-live="polite">
      {text}
    </div>
  );
}

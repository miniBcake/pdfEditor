/** 쪽 위에 얹는 층: 링크 · 양식 칸 · 메모, 편집 도구로 덧붙인 것, 내용 고치기.
    층 전체를 편집기 회전만큼 돌려 두므로 안쪽 자리는 모두 '돌리기 전 쪽' 비율 그대로 쓴다. */
import { Link2Off, StickyNote, Trash2 } from "lucide-react";
import { type CSSProperties, memo, type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { config } from "../config";
import { t } from "../i18n/ko";
import type { Edit, FieldInfo, FieldKind, Item, LinkInfo, Page, Rect, Rot } from "../lib/api";
import { images, infos, texts, usePageData } from "../lib/pageCache";
import { boxAt, dropItem, fromView, type MarkStyle, newItemId, type Pick, putItem, setField, shift, snap, type Tool, toView } from "../state/marks";

export interface MarkContext {
  /** null = 도구 줄이 닫힘: 읽기 · 링크 · 양식 채우기만 */
  tool: Tool | null;
  style: MarkStyle;
  picked: Pick | null;
  pick: (p: Pick | null) => void;
  change: (page: string, fn: (p: Page) => Page) => void;
  edit: (page: Page, edit: Edit) => void;
  link: (page: Page, link: LinkInfo) => void;
  sign: (page: Page, u: number, v: number) => void;
  fieldName: () => string;
}

const css = ([r, g, b]: readonly [number, number, number]) => `rgb(${r * 255} ${g * 255} ${b * 255})`;
const place = ([x0, y0, x1, y1]: Rect): CSSProperties => ({
  left: `${x0 * 100}%`,
  top: `${y0 * 100}%`,
  width: `${(x1 - x0) * 100}%`,
  height: `${(y1 - y0) * 100}%`,
});

/** 화면에 보이는 쪽에 대한 비율 (회전 반영) */
function viewAt(e: { clientX: number; clientY: number; currentTarget: Element }): [number, number] {
  const r = e.currentTarget.closest(".page")!.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
}
const point = (u: number, v: number, rot: Rot) => fromView([u, v, u, v], rot);

/** 저장할 때와 같은 규칙: 고른 글꼴, 그 글꼴에 없는 글자는 맑은 고딕 (src-tauri/src/font.rs) */
const fontStack = (font?: string) => `${font ? `${JSON.stringify(font)}, ` : ""}"Malgun Gothic", sans-serif`;
const canvas = document.createElement("canvas").getContext("2d")!;
function textSize(text: string, size: number, font?: string): [number, number] {
  canvas.font = `100px ${fontStack(font)}`;
  const rows = text.split("\n");
  const widest = Math.max(...rows.map((r) => canvas.measureText(r).width)) / 100;
  return [widest * size * 1.03 + 2, rows.length * config.textLine * size];
}

/** 글이나 글자 크기 · 글꼴이 바뀐 글상자를, 보이는 왼쪽 위를 붙잡고 다시 잰다 */
export function fitText(page: Page, item: Extract<Item, { type: "text" }>): Item {
  const [u, v] = toView(item.rect, item.turn);
  const [w, h] = textSize(item.text, item.size, item.font);
  return { ...item, rect: boxAt(page, item.turn, u, v, w, h) };
}

// ── 모양 ──

/** 상자 가운데에 놓을 때 보던 방향으로 세운 안쪽 (단위 pt, px 배로 늘림) */
function Upright({ page, rect, turn, px, children }: { page: Page; rect: Rect; turn: Rot; px: number; children: ReactNode }) {
  const [w, h] = [(rect[2] - rect[0]) * page.w, (rect[3] - rect[1]) * page.h];
  const [uw, uh] = turn % 180 ? [h, w] : [w, h];
  return (
    <div className="upright" style={{ width: uw, height: uh, transform: `translate(-50%, -50%) rotate(${-turn}deg) scale(${px})` }}>
      {children}
    </div>
  );
}

const turnOf = (i: Item): Rot => ("turn" in i ? i.turn : 0);

function ItemBody({ item }: { item: Item }) {
  switch (item.type) {
    case "text":
      return (
        <div className="item-text" style={{ fontSize: item.size, color: css(item.color), fontFamily: fontStack(item.font) }}>
          {item.text}
        </div>
      );
    case "image":
      return <img className="item-image" src={`data:image/png;base64,${item.png}`} alt={t.sign.title} draggable={false} />;
    case "note":
      return <NoteIcon />;
    case "field":
      return (
        <div className={`item-field kind-${item.kind}`}>
          <FieldValueView kind={item.kind} value={item.value} />
        </div>
      );
    default:
      return null;
  }
}

/** 저장한 파일의 메모 아이콘(marks.rs 의 note)과 같은 모양 */
const NoteIcon = () => (
  <svg viewBox="0 0 20 20" width="100%" height="100%" preserveAspectRatio="none" aria-hidden>
    <path d="M1 1h18v18H1z" fill="#ffd14a" stroke="#735705" />
    <path d="M4.4 6h11.2M4.4 10h11.2M4.4 14H11" stroke="#735705" strokeWidth="1.4" />
  </svg>
);

const FieldValueView = ({ kind, value }: { kind: string; value: string }) =>
  kind === "check" || kind === "radio" ? value ? <Check /> : null : <span>{value}</span>;
const Check = () => (
  <svg viewBox="0 0 10 10" aria-hidden>
    <path d="M2.2 4.8 4.2 7.2 8 2.6" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const Highlights = ({ page, picked }: { page: Page; picked?: string }) => (
  <div className="rotor" style={rotor(page)}>
    {page.items?.map((i) =>
      i.type === "highlight"
        ? i.rects.map((r, k) => <span key={`${i.id}${k}`} className={`item-highlight${picked === i.id ? " picked" : ""}`} style={{ ...place(r), background: css(i.color) }} />)
        : null,
    )}
  </div>
);

/** 돌리기 전 쪽 크기의 상자를 편집기 회전만큼 돌려 쪽에 맞춘다. 크기는 보이는 쪽에 대한 비율로 정한다. */
const rotor = (p: Page): CSSProperties => {
  const odd = p.rot % 180 !== 0;
  return { width: odd ? `${(p.w / p.h) * 100}%` : "100%", height: odd ? `${(p.h / p.w) * 100}%` : "100%", transform: `translate(-50%, -50%) rotate(${p.rot}deg)` };
};

/** 썸네일용: 덧붙인 것을 보여 주기만 한다 */
export const ItemsView = ({ page, px }: { page: Page; px: number }) =>
  page.items?.length ? (
    <>
      <Highlights page={page} />
      <div className="rotor" style={rotor(page)}>
        {page.items.map((i) =>
          i.type === "highlight" ? null : (
            <div key={i.id} className="box" style={place(i.rect)}>
              <Upright page={page} rect={i.rect} turn={turnOf(i)} px={px}>
                <ItemBody item={i} />
              </Upright>
            </div>
          ),
        )}
      </div>
    </>
  ) : null;

// ── 옮기기 · 크기 ──

interface BoxProps {
  page: Page;
  px: number;
  rect: Rect;
  turn: Rot;
  picked: boolean;
  resize?: "free" | "ratio";
  className?: string;
  label: string;
  onPick: () => void;
  onChange: (r: Rect) => void;
  onOpen?: () => void;
  children?: ReactNode;
}

function Box({ page, px, rect, turn, picked, resize, className = "", label, onPick, onChange, onOpen, children }: BoxProps) {
  const [live, setLive] = useState<Rect | null>(null);
  const start = useRef<{ u: number; v: number; resize: boolean } | null>(null);
  const r = live ?? rect;

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onPick();
    const [u, v] = viewAt(e);
    start.current = { u, v, resize: !!(e.target as HTMLElement).closest(".box-handle") };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s) return;
    const [u, v] = viewAt(e);
    // 살짝 떨린 클릭은 옮기기로 치지 않는다
    if (!live && Math.hypot((u - s.u) * page.w, (v - s.v) * page.h) * px < 3) return;
    const now = point(u, v, page.rot);
    if (!s.resize) {
      const from = point(s.u, s.v, page.rot);
      setLive(shift(rect, now[0] - from[0], now[1] - from[1]));
      return;
    }
    // 크기 손잡이는 바로 세워 본 상자의 오른쪽 아래에 있다
    const [x0, y0, x1, y1] = toView(rect, turn);
    const [pu, pv] = toView([now[0], now[1], now[0], now[1]], turn);
    const [pw, ph] = turn % 180 ? [page.h, page.w] : [page.w, page.h];
    let nx = Math.min(1, Math.max(x0 + 8 / pw, pu));
    let ny = Math.min(1, Math.max(y0 + 8 / ph, pv));
    if (resize === "ratio") {
      const k = Math.min(Math.max((nx - x0) / (x1 - x0), (ny - y0) / (y1 - y0)), (1 - x0) / (x1 - x0), (1 - y0) / (y1 - y0));
      nx = x0 + (x1 - x0) * k;
      ny = y0 + (y1 - y0) * k;
    }
    setLive(fromView([x0, y0, nx, ny], turn));
  };
  const up = () => {
    if (live) onChange(live);
    start.current = null;
    setLive(null);
  };

  const [w, h] = [(r[2] - r[0]) * page.w * px, (r[3] - r[1]) * page.h * px];
  return (
    <div
      className={`box box-live ${className}${picked ? " picked" : ""}`}
      style={place(r)}
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={picked}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => ((start.current = null), setLive(null))}
      onDoubleClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        if (picked) onOpen?.();
        else onPick();
      }}
    >
      {children && (
        <Upright page={page} rect={r} turn={turn} px={px}>
          {children}
        </Upright>
      )}
      {picked && resize && (
        <div className="upright" style={{ width: turn % 180 ? h : w, height: turn % 180 ? w : h, transform: `translate(-50%, -50%) rotate(${-turn}deg)` }}>
          <span className="box-handle" />
        </div>
      )}
    </div>
  );
}

// ── 양식 칸 ──

function FieldControl({ kind, value, options, label, disabled, onChange }: {
  kind: FieldInfo["kind"] | FieldKind;
  value: string;
  options: string[];
  label: string;
  disabled: boolean;
  onChange: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const common = { "aria-label": label, title: label, disabled, className: `field-control kind-${kind}` };
  if (kind === "check" || kind === "radio")
    return (
      <button type="button" {...common} role={kind === "check" ? "checkbox" : "radio"} aria-checked={!!value} onClick={() => onChange(value && kind === "check" ? "" : "on")}>
        {value && <Check />}
      </button>
    );
  if (kind === "choice")
    return (
      <select {...common} value={value} onChange={(e) => onChange(e.target.value)}>
        {!options.includes(value) && <option value={value}>{value}</option>}
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    );
  // 한 글자마다 되돌리기 기록이 쌓이지 않게 칸을 떠날 때 적용한다
  const input = { ...common, value: text, onChange: (e: { target: { value: string } }) => setText(e.target.value), onBlur: () => text !== value && onChange(text) };
  return kind === "multiline" ? <textarea {...input} /> : <input {...input} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />;
}

// ── 글 쓰는 칸 ──

function Writer({ value, className, style, hint, multi, onDone }: {
  value: string;
  className: string;
  style?: CSSProperties;
  hint?: string;
  multi?: boolean;
  onDone: (text: string | null, enter: boolean) => void;
}) {
  const [text, setText] = useState(value);
  const done = useRef(false);
  const finish = (v: string | null, enter = false) => {
    if (done.current) return;
    done.current = true;
    onDone(v, enter);
  };
  const ref = (el: HTMLInputElement | HTMLTextAreaElement | null) => {
    if (el && document.activeElement !== el) el.focus({ preventScroll: true });
  };
  const common = {
    className,
    style,
    value: text,
    placeholder: hint,
    "aria-label": hint,
    spellCheck: false,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
    onBlur: () => finish(text),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.nativeEvent.isComposing) return; // 한글을 조합하는 중
      if (e.key === "Escape") {
        e.stopPropagation();
        e.nativeEvent.stopImmediatePropagation();
        finish(null);
      } else if (e.key === "Enter" && (!multi || e.ctrlKey)) finish(text, true);
    },
  };
  return multi ? <textarea ref={ref} {...common} wrap="off" /> : <input ref={ref} {...common} />;
}

/** 메모 글 상자. 층이 돌아가 있어도 화면에서는 바로 선다. */
const Pop = ({ rot, children }: { rot: Rot; children: ReactNode }) => (
  <div className="mark-pop" style={{ rotate: `${-rot}deg` }} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
    {children}
  </div>
);

// ── 층 ──

export const MarkLayer = memo(function MarkLayer({ page, px, ctx }: { page: Page; px: number; ctx: MarkContext }) {
  const open = ctx.tool !== null;
  const tool = ctx.tool ?? "select";
  const reading = tool === "select";
  const { rot } = page;
  const info = usePageData(infos, page);
  const editing = tool === "edit";
  const runs = usePageData(texts, page, editing || tool === "highlight");
  const pics = usePageData(images, page, editing);

  const [draft, setDraft] = useState<Item | null>(null);
  const [line, setLine] = useState<number | null>(null);
  const [area, setArea] = useState<Rect | null>(null); // 보이는 쪽 기준
  const [shown, setShown] = useState<number | null>(null); // 펼친 원래 메모
  const from = useRef<[number, number] | null>(null);
  const wasWriting = useRef(false);
  useEffect(() => (setDraft(null), setLine(null), setShown(null)), [tool, open]);

  const dropped = new Set(page.drop);
  const put = (i: Item) => ctx.change(page.id, (p) => putItem(p, i));
  const isPicked = (id: string) => ctx.picked?.page === page.id && ctx.picked.item === id;

  const finish = (item: Item, text: string | null) => {
    setDraft(null);
    if (text === null || (item.type !== "text" && item.type !== "note")) return;
    const exists = page.items?.some((i) => i.id === item.id);
    if (!text.trim()) return exists ? ctx.change(page.id, (p) => dropItem(p, item.id)) : undefined;
    if (exists && text === item.text) return;
    const next = { ...item, text };
    put(next.type === "text" ? fitText(page, next) : next);
    ctx.pick({ page: page.id, item: item.id });
  };

  // 빈 곳 누르기 (메모 · 글상자 · 서명)
  const click = (e: React.MouseEvent) => {
    if (wasWriting.current) return; // 쓰던 글을 끝낸 클릭
    const [u, v] = viewAt(e);
    const base = { id: newItemId(), text: "" };
    if (tool === "note") {
      const n = config.noteSize;
      const [vw, vh] = rot % 180 ? [page.h, page.w] : [page.w, page.h];
      setDraft({ ...base, type: "note", rect: boxAt(page, rot, u - n / 2 / vw, v - n / 2 / vh, n, n) });
    } else if (tool === "text") {
      const { size, text: color, font } = ctx.style;
      const h = size * config.textLine;
      setDraft({ ...base, type: "text", size, color, font, turn: rot, rect: boxAt(page, rot, u, v - h / 2 / (rot % 180 ? page.w : page.h), size * 8, h) });
    } else if (tool === "sign") ctx.sign(page, u, v);
  };

  // 끌어서 네모 (형광펜 · 양식 칸)
  const drags = tool === "highlight" || tool === "form";
  const down = (e: PointerEvent<HTMLDivElement>) => {
    wasWriting.current = !!draft;
    if (e.button !== 0) return;
    ctx.pick(null);
    if (!drags) return;
    from.current = viewAt(e);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!from.current) return;
    const [u, v] = viewAt(e).map((x) => Math.min(1, Math.max(0, x)));
    const [a, b] = from.current;
    setArea([Math.min(a, u), Math.min(b, v), Math.max(a, u), Math.max(b, v)]);
  };
  const up = () => {
    const start = from.current;
    from.current = null;
    setArea(null);
    if (!start) return;
    const [vw, vh] = rot % 180 ? [page.h, page.w] : [page.w, page.h];
    const big = area && (area[2] - area[0]) * vw > 6 && (area[3] - area[1]) * vh > 6;
    if (tool === "highlight") {
      if (!area) return;
      const box = fromView(area, rot);
      const rects = snap(box, runs ?? []);
      if (rects.length || big) put({ id: newItemId(), type: "highlight", rects: rects.length ? rects : [box], color: ctx.style.highlight });
      return;
    }
    const { kind } = ctx.style;
    const [w, h] = kind === "check" ? [16, 16] : kind === "multiline" ? [220, 80] : [160, 22];
    const rect = big ? fromView(area, rot) : boxAt(page, rot, start[0], start[1], w, h);
    const id = newItemId();
    put({ id, type: "field", rect, name: ctx.fieldName(), kind, value: "", options: [], turn: rot });
    ctx.pick({ page: page.id, item: id });
  };

  const fieldValue = (f: FieldInfo) => {
    if (f.kind !== "radio") return page.fields?.[f.annot] ?? f.value;
    const on = info!.fields.find((g) => g.kind === "radio" && g.name === f.name && page.fields?.[g.annot] === "on");
    return on ? (on.annot === f.annot ? "on" : "") : f.value;
  };
  const fill = (f: FieldInfo, value: string) =>
    ctx.change(page.id, (p) => setField(p, f.annot, value, f.kind === "radio" ? info!.fields.filter((g) => g.name === f.name).map((g) => g.annot) : []));

  return (
    <div className={`rotor marks${reading ? "" : ` marks-${tool}`}`} style={rotor(page)}>
      {open && !reading && <div className="marks-catch" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => ((from.current = null), setArea(null))} onClick={click} />}

      {reading &&
        info?.links.map((l) =>
          dropped.has(l.annot) ? null : (
            <button
              key={`l${l.annot}`}
              type="button"
              className={`mark-link${l.page === null && !l.url ? " blocked" : ""}`}
              style={place(l.rect)}
              title={l.url ?? (l.page !== null ? t.link.page(l.page + 1) : t.link.blocked)}
              onClick={() => ctx.link(page, l)}
            >
              {l.page === null && !l.url && <Link2Off className="icon" aria-hidden />}
            </button>
          ),
        )}

      {info?.fields.map((f) =>
        dropped.has(f.annot) ? null : (
          <div key={`f${f.annot}`} className="box" style={place(f.rect)}>
            <Upright page={page} rect={f.rect} turn={0} px={px}>
              <FieldControl kind={f.kind} value={fieldValue(f)} options={f.options} label={f.name} disabled={!reading} onChange={(v) => fill(f, v)} />
            </Upright>
          </div>
        ),
      )}

      {/* 원래 있던 메모 · 주석. 글을 가리지 않게 큰 것은 도구 줄을 열었을 때만 통째로 누를 수 있다 */}
      {reading &&
        info?.notes.map((n) => {
          if (dropped.has(n.annot) || (!open && !n.text)) return null;
          const big = (n.rect[2] - n.rect[0]) * page.w > 40 || (n.rect[3] - n.rect[1]) * page.h > 40;
          return (
            <div key={`n${n.annot}`} className="box" style={place(n.rect)}>
              <button type="button" className={`mark-note${big && !open ? " corner" : ""}`} aria-label={n.text || t.mark.noText} title={n.text} onClick={() => setShown(shown === n.annot ? null : n.annot)}>
                {big && !open && <StickyNote className="icon" aria-hidden />}
              </button>
              {shown === n.annot && (
                <Pop rot={rot}>
                  <p>{n.text || t.mark.noText}</p>
                  {open && (
                    <button type="button" className="button" onClick={() => (setShown(null), ctx.edit(page, { type: "dropAnnot", annot: n.annot }))}>
                      <Trash2 className="icon" strokeWidth={1.75} aria-hidden />
                      {t.mark.remove}
                    </button>
                  )}
                </Pop>
              )}
            </div>
          );
        })}

      {page.items?.map((i) => {
        if (i.type === "highlight" || draft?.id === i.id) return null;
        const body = <ItemBody item={i} />;
        if (!open && i.type === "field")
          return (
            <div key={i.id} className="box" style={place(i.rect)}>
              <Upright page={page} rect={i.rect} turn={i.turn} px={px}>
                <FieldControl kind={i.kind} value={i.value} options={i.options} label={i.name} disabled={false} onChange={(value) => put({ ...i, value })} />
              </Upright>
            </div>
          );
        if (!open || tool === "highlight" || editing)
          return (
            <div key={i.id} className={`box${i.type === "note" && !open ? " box-read" : ""}`} style={place(i.rect)} title={i.type === "note" ? i.text : undefined}>
              <Upright page={page} rect={i.rect} turn={turnOf(i)} px={px}>
                {body}
              </Upright>
            </div>
          );
        return (
          <Box
            key={i.id}
            page={page}
            px={px}
            rect={i.rect}
            turn={turnOf(i)}
            picked={isPicked(i.id)}
            resize={i.type === "image" ? "ratio" : i.type === "field" ? "free" : undefined}
            label={i.type === "field" ? i.name : i.type === "image" ? t.sign.title : i.text}
            onPick={() => ctx.pick({ page: page.id, item: i.id })}
            onChange={(rect) => put({ ...i, rect })}
            onOpen={i.type === "text" || i.type === "note" ? () => setDraft(i) : undefined}
          >
            {body}
          </Box>
        );
      })}

      {editing &&
        pics?.map((g) => (
          <Box
            key={`g${g.object}`}
            className="box-hover"
            page={page}
            px={px}
            rect={g.rect}
            turn={0}
            picked={ctx.picked?.page === page.id && ctx.picked.image === g.object}
            resize="ratio"
            label={t.dialog.imageFilter}
            onPick={() => ctx.pick({ page: page.id, image: g.object })}
            onChange={(rect) => ctx.edit(page, { type: "moveImage", object: g.object, rect })}
          />
        ))}
      {editing &&
        runs?.map((r, i) =>
          r.vertical || !r.text.trim() ? null : line === i ? (
            <Writer
              key={`t${i}`}
              value={r.text}
              className="line-input"
              style={{ left: `${r.rect[0] * 100}%`, top: `${r.rect[1] * 100}%`, minWidth: `${(r.rect[2] - r.rect[0]) * 100}%`, height: `${(r.rect[3] - r.rect[1]) * 100}%`, fontSize: (r.rect[3] - r.rect[1]) * page.h * px * 0.8, fontFamily: fontStack(ctx.style.editFont), color: ctx.style.editColor ? css(ctx.style.editColor) : undefined }}
              onDone={(text, enter) => {
                setLine(null);
                const { editFont: font, editColor } = ctx.style;
                // 글은 그대로 두고 글꼴 · 색만 바꾸는 것은 Enter 로 분명히 했을 때만
                if (text !== null && (text !== r.text || (enter && (font || editColor)))) ctx.edit(page, { type: "text", rect: r.rect, old: r.text, new: text, font, color: editColor ?? undefined });
              }}
            />
          ) : (
            <button key={`t${i}`} type="button" className="line-box" style={place(r.rect)} aria-label={r.text} onClick={() => (ctx.pick(null), setLine(i))} />
          ),
        )}

      {area && <span className={`area area-${tool}`} style={place(fromView(area, rot))} />}

      {draft?.type === "text" && (
        <div className="box box-writing" style={place(draft.rect)}>
          <Upright page={page} rect={draft.rect} turn={draft.turn} px={px}>
            <Writer multi value={draft.text} className="item-text item-writer" style={{ fontSize: draft.size, color: css(draft.color), fontFamily: fontStack(draft.font) }} hint={t.mark.textHint} onDone={(v) => finish(draft, v)} />
          </Upright>
        </div>
      )}
      {draft?.type === "note" && (
        <div className="box box-writing" style={place(draft.rect)}>
          <NoteIcon />
          <Pop rot={rot}>
            <Writer multi value={draft.text} className="note-writer" hint={t.mark.noteHint} onDone={(v) => finish(draft, v)} />
          </Pop>
        </div>
      )}
    </div>
  );
});

/** 끌어 고른 글자가 놓인 자리를 쪽마다 줄별로 */
export function selectedRects(): Map<string, Rect[]> {
  const out = new Map<string, Rect[]>();
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return out;
  const range = sel.getRangeAt(0);
  for (const span of document.querySelectorAll<HTMLElement>(".viewer .text-layer span")) {
    if (!range.intersectsNode(span) || !span.firstChild) continue;
    const part = document.createRange();
    part.selectNodeContents(span);
    if (span.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
    if (span.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
    if (part.collapsed) continue;
    const r = part.getBoundingClientRect();
    const page = span.closest<HTMLElement>(".page")!;
    const b = page.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const view: Rect = [(r.left - b.left) / b.width, (r.top - b.top) / b.height, (r.right - b.left) / b.width, (r.bottom - b.top) / b.height];
    const id = page.dataset.page!;
    out.set(id, [...(out.get(id) ?? []), fromView(view, Number(page.dataset.rot) as Rot)]);
  }
  return out;
}

/** 보이는 자리 (u, v) 에 있는 형광펜 */
export function highlightAt(page: Page, u: number, v: number): string | undefined {
  const [x, y] = point(u, v, page.rot);
  return page.items?.findLast((i) => i.type === "highlight" && i.rects.some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1))?.id;
}

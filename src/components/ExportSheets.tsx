/** 내보내기 패널(추출 · 이미지 · 용량 줄이기)과 서명 패널 */
import { type FormEvent, type PointerEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { config } from "../config";
import { t } from "../i18n/ko";
import { api, displaySize, type ImageOptions, type Page, type Picture, type Shrink } from "../lib/api";
import { platform } from "../lib/platform";
import { formatRanges, parseRanges } from "../lib/ranges";
import { Sheet } from "./ui";

export function ShrinkField({ value, onChange }: { value: Shrink; onChange: (s: Shrink) => void }) {
  return (
    <div className="field">
      <span className="field-label">{t.shrink.label}</span>
      <Segmented name="shrink" value={value} options={{ lossless: t.shrink.lossless, normal: t.shrink.normal, small: t.shrink.small }} onChange={onChange} />
      <p className="form-note">{t.shrink.hint[value]}</p>
    </div>
  );
}

export function Segmented<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: Record<T, string>; onChange: (v: T) => void }) {
  return (
    <fieldset className="segmented" aria-label={name}>
      {(Object.keys(options) as T[]).map((k) => (
        <label key={k} className={value === k ? "on" : ""}>
          <input type="radio" name={name} checked={value === k} onChange={() => onChange(k)} />
          {options[k]}
        </label>
      ))}
    </fieldset>
  );
}

function ExportForm({ title, run, rows, total, onRun, onClose, children }: {
  title: string;
  run: string;
  rows: number[];
  total: number;
  onRun: (rows: number[]) => void;
  onClose: () => void;
  children: (rows: number[]) => ReactNode;
}) {
  const [text, setText] = useState(() => formatRanges(rows));
  const parsed = useMemo(() => {
    try {
      return { rows: [...new Set(parseRanges(text, total).flat())], error: null };
    } catch (e) {
      return { rows: [], error: (e as Error).message };
    }
  }, [text, total]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (parsed.rows.length) onRun(parsed.rows);
  };
  return (
    <Sheet title={title} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span className="field-label">{t.extract.pages}</span>
          <input className="input" value={text} placeholder={t.extract.rangeHint} onChange={(e) => setText(e.target.value)} aria-invalid={!!parsed.error} autoFocus onFocus={(e) => e.target.select()} />
        </label>
        {parsed.error && <p className="form-note error">{parsed.error}</p>}
        {children(parsed.rows)}
        <Actions run={run} disabled={!parsed.rows.length} onClose={onClose} />
      </form>
    </Sheet>
  );
}

const Actions = ({ run, disabled, onClose }: { run: string; disabled?: boolean; onClose: () => void }) => (
  <div className="form-actions">
    <button type="button" className="button" onClick={onClose}>
      {t.dialog.cancel}
    </button>
    <button type="submit" className="button button-primary" disabled={disabled}>
      {run}
    </button>
  </div>
);

export function ExtractSheet({ rows, total, onRun, onClose }: { rows: number[]; total: number; onRun: (rows: number[], shrink: Shrink) => void; onClose: () => void }) {
  const [shrink, setShrink] = useState<Shrink>("lossless");
  return (
    <ExportForm title={t.extract.title} run={t.extract.run} rows={rows} total={total} onRun={(r) => onRun(r, shrink)} onClose={onClose}>
      {(r) => (
        <>
          <ShrinkField value={shrink} onChange={setShrink} />
          {r.length > 0 && <p className="form-note">{t.extract.count(r.length)}</p>}
        </>
      )}
    </ExportForm>
  );
}

export function ImageSheet({ pages, rows, onRun, onClose }: { pages: Page[]; rows: number[]; onRun: (rows: number[], options: ImageOptions) => void; onClose: () => void }) {
  const s = t.image;
  const [format, setFormat] = useState<"png" | "jpg">("png");
  const [dpi, setDpi] = useState<number>(config.imageDpi);
  const [quality, setQuality] = useState<number>(config.jpgQuality);
  return (
    <ExportForm title={s.title} run={s.run} rows={rows} total={pages.length} onRun={(r) => onRun(r, { dpi, quality: format === "jpg" ? quality : null })} onClose={onClose}>
      {(r) => {
        const [w, h] = r.length ? displaySize(pages[r[0]]) : [0, 0];
        return (
          <>
            <div className="field">
              <span className="field-label">{s.format}</span>
              <Segmented name="format" value={format} options={{ png: s.png, jpg: s.jpg }} onChange={setFormat} />
            </div>
            <label className="field">
              <span className="field-label">{s.dpi}</span>
              <select className="input" value={dpi} onChange={(e) => setDpi(Number(e.target.value))}>
                {config.imageDpis.map((d) => (
                  <option key={d} value={d}>
                    {s.dpiValue(d)}
                  </option>
                ))}
              </select>
            </label>
            {format === "jpg" && (
              <label className="field">
                <span className="field-label">{`${s.quality} ${quality}`}</span>
                <input type="range" min={40} max={100} step={5} value={quality} onChange={(e) => setQuality(Number(e.target.value))} />
              </label>
            )}
            {r.length > 0 && <p className="form-note">{s.size(Math.round((w * dpi) / 72), Math.round((h * dpi) / 72))}</p>}
          </>
        );
      }}
    </ExportForm>
  );
}

export function ShrinkSheet({ onRun, onClose }: { onRun: (s: Shrink) => void; onClose: () => void }) {
  const [shrink, setShrink] = useState<Shrink>("normal");
  return (
    <Sheet title={t.shrink.title} onClose={onClose}>
      <form className="form" onSubmit={(e) => (e.preventDefault(), onRun(shrink))}>
        <p className="form-note">{t.shrink.body}</p>
        <ShrinkField value={shrink} onChange={setShrink} />
        <Actions run={t.shrink.run} onClose={onClose} />
      </form>
    </Sheet>
  );
}

/** 서명 그리기 · 그림 불러오기. 서명은 메모리에만 둔다 (디스크에 남기지 않는다). */
export function SignSheet({ folder, onUse, onClose }: { folder: string; onUse: (p: Picture) => void; onClose: () => void }) {
  const s = t.sign;
  const pad = useRef<HTMLCanvasElement>(null);
  const last = useRef<[number, number] | null>(null);
  const [drawn, setDrawn] = useState(false);
  const at = (e: PointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [((e.clientX - r.left) * e.currentTarget.width) / r.width, ((e.clientY - r.top) * e.currentTarget.height) / r.height];
  };
  const draw = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!last.current) return;
    const ctx = pad.current!.getContext("2d")!;
    ctx.lineWidth = e.pointerType === "pen" ? 3 + 7 * e.pressure : 6;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#10131a";
    for (const p of e.nativeEvent.getCoalescedEvents?.().length ? e.nativeEvent.getCoalescedEvents() : [e.nativeEvent]) {
      const now = at({ ...e, clientX: p.clientX, clientY: p.clientY, currentTarget: pad.current! });
      ctx.beginPath();
      ctx.moveTo(...last.current);
      ctx.lineTo(...now);
      ctx.stroke();
      last.current = now;
    }
  };
  const clear = () => {
    pad.current!.getContext("2d")!.clearRect(0, 0, pad.current!.width, pad.current!.height);
    setDrawn(false);
  };
  return (
    <Sheet title={s.title} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const p = trim(pad.current!);
          if (p) onUse(p);
        }}
      >
        <p className="form-note">{s.body}</p>
        <canvas
          ref={pad}
          className="sign-pad"
          width={936}
          height={450}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            last.current = at(e);
            setDrawn(true);
            draw(e);
          }}
          onPointerMove={draw}
          onPointerUp={() => (last.current = null)}
          onPointerCancel={() => (last.current = null)}
        />
        <div className="field-row">
          <button type="button" className="button" onClick={clear} disabled={!drawn}>
            {s.clear}
          </button>
          <button
            type="button"
            className="button"
            onClick={async () => {
              const path = await platform.pickImage(s.pick, folder || undefined);
              if (!path) return;
              try {
                onUse(await api.readPicture(path));
              } catch {
                await platform.error(t.error.kinds.invalid);
              }
            }}
          >
            {s.file}
          </button>
        </div>
        <p className="form-note">{s.note}</p>
        <Actions run={s.use} disabled={!drawn} onClose={onClose} />
      </form>
    </Sheet>
  );
}

/** 그린 부분만 잘라 PNG 로 */
function trim(canvas: HTMLCanvasElement): Picture | null {
  const { width, height } = canvas;
  const px = canvas.getContext("2d")!.getImageData(0, 0, width, height).data;
  let [x0, y0, x1, y1] = [width, height, -1, -1];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (px[(y * width + x) * 4 + 3]) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
  if (x1 < 0) return null;
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext("2d")!.drawImage(canvas, -x0, -y0);
  return { png: out.toDataURL("image/png").split(",")[1], w: out.width, h: out.height };
}

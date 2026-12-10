/** 비어 있을 때 화면, 분할 · 암호 패널, 열기 암호 입력. */
import { ExternalLink, FileDown, FolderOpen, Lock, Scale } from "lucide-react";
import appIcon from "../../app-icon.svg";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n/ko";
import { api } from "../lib/api";
import { chunk, parseRanges } from "../lib/ranges";
import { platform } from "../lib/platform";
import { Sheet } from "./ui";

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const dirName = (p: string) => p.slice(0, Math.max(0, p.length - baseName(p).length - 1));

export function EmptyState({ recent, hot, onPick, onRecent }: { recent: string[]; hot: boolean; onPick: () => void; onRecent: (p: string) => void }) {
  return (
    <div className="empty">
      <div className={`dropzone${hot ? " hot" : ""}`}>
        <FileDown className="dropzone-icon" strokeWidth={1.5} aria-hidden />
        <h1>{t.empty.title}</h1>
        <p>{t.empty.body}</p>
        <button type="button" className="button button-primary" onClick={onPick}>
          <FolderOpen className="icon" strokeWidth={1.75} aria-hidden />
          {t.empty.pick}
        </button>
      </div>
      {recent.length > 0 && (
        <section className="recent">
          <h2>{t.empty.recent}</h2>
          <ul>
            {recent.map((p) => (
              <li key={p}>
                <button type="button" onClick={() => onRecent(p)} title={p}>
                  <span className="recent-name">{baseName(p)}</span>
                  <span className="recent-dir">{dirName(p)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export interface SplitPlan {
  folder: string;
  groups: number[][];
  names: string[];
}

export function SplitSheet({ total, folder: initialFolder, prefix: initialPrefix, onRun, onClose }: {
  total: number;
  folder: string;
  prefix: string;
  onRun: (plan: SplitPlan) => void;
  onClose: () => void;
}) {
  const s = t.split;
  const [mode, setMode] = useState<"count" | "range">("count");
  const [every, setEvery] = useState(1);
  const [ranges, setRanges] = useState("");
  const [folder, setFolder] = useState(initialFolder);
  const [prefix, setPrefix] = useState(initialPrefix);

  const result = useMemo(() => {
    try {
      const groups = mode === "count" ? chunk(total, Math.max(1, every)) : parseRanges(ranges, total);
      return { groups, message: s.preview(groups.length, total), ok: true };
    } catch (e) {
      return { groups: [], message: (e as Error).message, ok: false };
    }
  }, [mode, every, ranges, total, s]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!result.ok) return;
    const names = result.groups.map((g) => `${prefix.trim()}_${g.length === 1 ? g[0] + 1 : `${g[0] + 1}-${g.at(-1)! + 1}`}.pdf`);
    onRun({ folder, groups: result.groups, names });
  };

  const error = !folder ? s.noFolder : !prefix.trim() ? s.noPrefix : result.ok ? null : result.message;

  return (
    <Sheet title={s.title} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <fieldset className="segmented" aria-label={s.title}>
          <label className={mode === "count" ? "on" : ""}>
            <input type="radio" name="mode" checked={mode === "count"} onChange={() => setMode("count")} />
            {s.byCount}
          </label>
          <label className={mode === "range" ? "on" : ""}>
            <input type="radio" name="mode" checked={mode === "range"} onChange={() => setMode("range")} />
            {s.byRange}
          </label>
        </fieldset>
        {mode === "count" ? (
          <label className="field field-inline">
            <Stepper value={every} min={1} max={total} onChange={setEvery} />
            <span>{s.every}</span>
          </label>
        ) : (
          <label className="field">
            <input className="input" value={ranges} onChange={(e) => setRanges(e.target.value)} placeholder={s.rangeHint} autoFocus />
          </label>
        )}
        <label className="field">
          <span className="field-label">{s.folder}</span>
          <span className="field-row">
            <input className="input" value={folder} onChange={(e) => setFolder(e.target.value)} />
            <button
              type="button"
              className="button"
              onClick={async () => {
                const d = await platform.pickFolder(s.folder, folder);
                if (d) setFolder(d);
              }}
            >
              {s.browse}
            </button>
          </span>
        </label>
        <label className="field">
          <span className="field-label">{s.prefix}</span>
          <input className="input" value={prefix} onChange={(e) => setPrefix(e.target.value)} />
        </label>
        <p className={`form-note${error ? " error" : ""}`}>{error ?? result.message}</p>
        <div className="form-actions">
          <button type="button" className="button" onClick={onClose}>
            {t.dialog.cancel}
          </button>
          <button type="submit" className="button button-primary" disabled={!!error}>
            {s.run}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function Stepper({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (v: number) => void }) {
  const set = (v: number) => onChange(Math.min(max, Math.max(min, v || min)));
  return (
    <span className="stepper">
      <button type="button" aria-label="-1" onClick={() => set(value - 1)} disabled={value <= min}>
        −
      </button>
      <input className="input" inputMode="numeric" value={value} onChange={(e) => set(Number.parseInt(e.target.value.replace(/\D/g, ""), 10))} />
      <button type="button" aria-label="+1" onClick={() => set(value + 1)} disabled={value >= max}>
        +
      </button>
    </span>
  );
}

export function PasswordSaveSheet({ onSave, onClose }: { onSave: (pw: string) => void; onClose: () => void }) {
  const p = t.password;
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const mismatch = b.length > 0 && a !== b;
  return (
    <Sheet title={p.saveTitle} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (a && a === b) onSave(a);
        }}
      >
        <p className="form-note">{p.saveBody}</p>
        <label className="field">
          <span className="field-label">{p.field}</span>
          <input className="input" type="password" value={a} onChange={(e) => setA(e.target.value)} autoFocus />
        </label>
        <label className="field">
          <span className="field-label">{p.confirm}</span>
          <input className="input" type="password" value={b} onChange={(e) => setB(e.target.value)} aria-invalid={mismatch} />
        </label>
        {mismatch && <p className="form-note error">{p.mismatch}</p>}
        <div className="form-actions">
          <button type="button" className="button" onClick={onClose}>
            {p.cancel}
          </button>
          <button type="submit" className="button button-primary" disabled={!a || a !== b}>
            <Lock className="icon" strokeWidth={1.75} aria-hidden />
            {p.save}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** 프로그램 정보: 이름 · 버전 · 만든 이 · 개발 도구 · 사용 기술, 라이선스 폴더와 GitHub 열기 */
export function AboutSheet({ onClose }: { onClose: () => void }) {
  const a = t.about;
  const [version, setVersion] = useState("");
  useEffect(() => {
    void api.version().then(setVersion, () => {});
  }, []);
  const open = (kind: "licenses" | "github") => api.openLink(kind).catch((e) => platform.error(a.openFailed, String(e?.detail ?? e)));
  return (
    <Sheet title={t.action.about} onClose={onClose}>
      <div className="form">
        <div className="about-head">
          <img className="about-icon" src={appIcon} alt="" />
          <div>
            <p className="about-name">{a.name}</p>
            {version && <p className="form-note">{a.version(version)}</p>}
          </div>
        </div>
        <dl className="about-facts">
          <dt>{a.maker}</dt>
          <dd>{a.makerName}</dd>
          <dt>{a.tools}</dt>
          <dd>{a.toolsValue}</dd>
          <dt>{a.tech}</dt>
          <dd>{a.techValue}</dd>
        </dl>
        <div className="about-links">
          <button type="button" className="button" onClick={() => void open("licenses")}>
            <Scale className="icon" strokeWidth={1.75} aria-hidden />
            {a.licenses}
          </button>
          <button type="button" className="button" onClick={() => void open("github")}>
            <ExternalLink className="icon" strokeWidth={1.75} aria-hidden />
            {a.github}
          </button>
        </div>
        <div className="form-actions">
          <button type="button" className="button button-primary" onClick={onClose} autoFocus>
            {a.close}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

/** 암호가 걸린 문서를 열 때. 확인 → 암호 문자열, 취소 → null */
export function PasswordPrompt({ name, wrong, onDone }: { name: string; wrong: boolean; onDone: (pw: string | null) => void }) {
  const p = t.password;
  const [pw, setPw] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), [wrong]);
  return (
    <div className="scrim" onKeyDown={(e) => e.key === "Escape" && onDone(null)}>
      <form
        className="modal"
        role="dialog"
        aria-label={p.openTitle}
        onSubmit={(e) => {
          e.preventDefault();
          onDone(pw);
        }}
      >
        <Lock className="modal-icon" strokeWidth={1.5} aria-hidden />
        <h2>{p.openTitle}</h2>
        <p>{wrong ? p.wrong : p.openBody(name)}</p>
        <input ref={input} className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} aria-label={p.field} aria-invalid={wrong} />
        <div className="form-actions">
          <button type="button" className="button" onClick={() => onDone(null)}>
            {p.cancel}
          </button>
          <button type="submit" className="button button-primary" disabled={!pw}>
            {p.open}
          </button>
        </div>
      </form>
    </div>
  );
}

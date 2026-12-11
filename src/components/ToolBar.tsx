/** 편집 도구 줄. 왼쪽은 도구, 오른쪽은 그 도구나 고른 것의 설정. */
import { FormInput, Highlighter, ImageUp, MousePointer2, PenLine, Signature, StickyNote, Trash2, Type, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { config } from "../config";
import { t } from "../i18n/ko";
import { api, type Color, type FieldKind, type Item } from "../lib/api";
import { fromHex, type MarkStyle, toHex, type Tool } from "../state/marks";
import { Divider, IconButton } from "./ui";

const tools: [Tool, LucideIcon][] = [
  ["select", MousePointer2],
  ["highlight", Highlighter],
  ["note", StickyNote],
  ["text", Type],
  ["sign", Signature],
  ["form", FormInput],
  ["edit", PenLine],
];

export interface ToolBarProps {
  tool: Tool;
  style: MarkStyle;
  /** 고른 덧붙인 것 */
  item: Item | undefined;
  /** 쪽에 원래 있던 그림을 골랐는지 */
  image: boolean;
  onTool: (t: Tool) => void;
  onStyle: (s: Partial<MarkStyle>) => void;
  /** more = 바로 앞 변화에 이어지는 것 (되돌리기 한 번으로 묶음) */
  onItem: (i: Item, more?: boolean) => void;
  onRemove: () => void;
  onReplaceImage: () => void;
  onChangeSign: () => void;
  onClose: () => void;
}

export function ToolBar({ tool, style, item, image, onTool, onStyle, onItem, onRemove, onReplaceImage, onChangeSign, onClose }: ToolBarProps) {
  const mode = item?.type ?? (tool === "form" ? "field" : tool);
  return (
    <div className="toolbar" role="toolbar" aria-label={t.action.tools}>
      {tools.map(([id, icon]) => (
        <IconButton key={id} icon={icon} label={t.tool[id]} showLabel pressed={tool === id} onClick={() => onTool(id)} />
      ))}
      <Divider />
      <div className="tool-options">
        {mode === "highlight" && (
          <Swatches
            colors={config.highlightColors}
            value={item?.type === "highlight" ? item.color : style.highlight}
            onPick={(c, more) => (onStyle({ highlight: c }), item?.type === "highlight" && onItem({ ...item, color: c }, more))}
          />
        )}
        {mode === "text" && (
          <>
            <Swatches
              colors={config.textColors}
              value={item?.type === "text" ? item.color : style.text}
              onPick={(c, more) => (onStyle({ text: c }), item?.type === "text" && onItem({ ...item, color: c }, more))}
            />
            <FontSelect
              none={t.tool.defaultFont}
              value={(item?.type === "text" ? item.font : style.font) ?? ""}
              onPick={(font) => (onStyle({ font }), item?.type === "text" && onItem({ ...item, font }))}
            />
            <select
              className="input tool-select"
              aria-label={t.tool.size}
              title={t.tool.size}
              value={item?.type === "text" ? item.size : style.size}
              onChange={(e) => (onStyle({ size: Number(e.target.value) }), item?.type === "text" && onItem({ ...item, size: Number(e.target.value) }))}
            >
              {config.textSizes.map((s) => (
                <option key={s} value={s}>{`${s}pt`}</option>
              ))}
            </select>
          </>
        )}
        {tool === "edit" && !image && (
          <>
            <Swatches colors={config.textColors} value={style.editColor} onPick={(editColor) => onStyle({ editColor })} onNone={() => onStyle({ editColor: null })} />
            <FontSelect none={t.tool.sameFont} value={style.editFont} onPick={(editFont) => onStyle({ editFont })} />
          </>
        )}
        {mode === "field" && (
          <select
            className="input tool-select"
            aria-label={t.tool.form}
            value={item?.type === "field" ? item.kind : style.kind}
            onChange={(e) => (onStyle({ kind: e.target.value as FieldKind }), item?.type === "field" && onItem({ ...item, kind: e.target.value as FieldKind, value: "" }))}
          >
            {(Object.keys(t.tool.kinds) as FieldKind[]).map((k) => (
              <option key={k} value={k}>
                {t.tool.kinds[k]}
              </option>
            ))}
          </select>
        )}
        {item?.type === "field" && (
          <>
            <TextBox key={`n${item.id}`} label={t.mark.fieldName} value={item.name} onDone={(name) => name.trim() && onItem({ ...item, name: name.trim() })} />
            {item.kind === "choice" && (
              <TextBox
                key={`o${item.id}`}
                wide
                label={t.mark.fieldOptions}
                hint={t.mark.optionsHint}
                value={item.options.join(", ")}
                onDone={(v) => onItem({ ...item, options: [...new Set(v.split(",").map((s) => s.trim()).filter(Boolean))] })}
              />
            )}
          </>
        )}
        {tool === "sign" && !item && (
          <button type="button" className="button" onClick={onChangeSign}>
            {t.sign.change}
          </button>
        )}
        {image && <IconButton icon={ImageUp} label={t.mark.replaceImage} showLabel onClick={onReplaceImage} />}
        {(item || image) && <IconButton icon={Trash2} label={t.mark.remove} title={`${t.mark.remove} (Delete)`} showLabel onClick={onRemove} />}
        {!item && !image && tool !== "select" && <span className="tool-hint">{t.tool.hint[tool]}</span>}
      </div>
      <IconButton icon={X} label={t.tool.close} onClick={onClose} />
    </div>
  );
}

// 도구 줄을 처음 열 때 한 번만 읽는다. 실패하면 다음에 다시
let names: Promise<string[]> | undefined;
const fontNames = () => (names ??= api.fontNames().catch(() => ((names = undefined), [])));

function FontSelect({ none, value, onPick }: { none: string; value: string; onPick: (f: string) => void }) {
  const [all, setAll] = useState<string[]>([]);
  useEffect(() => void fontNames().then(setAll), []);
  return (
    <select className="input tool-select tool-font" aria-label={t.tool.font} title={value || none} value={value} onChange={(e) => onPick(e.target.value)}>
      <option value="">{none}</option>
      {value && !all.includes(value) && <option>{value}</option>}
      {all.map((f) => (
        <option key={f}>{f}</option>
      ))}
    </select>
  );
}

function Swatches({ colors, value, onPick, onNone }: {
  colors: readonly (readonly [number, number, number])[];
  value: Color | null;
  onPick: (c: Color, more?: boolean) => void;
  /** 있으면 '원래 색대로' 단추를 앞에 둔다 */
  onNone?: () => void;
}) {
  const picking = useRef(false);
  const own = !!value && !colors.some((c) => c.every((v, k) => v === value[k]));
  return (
    <div className="swatches" role="radiogroup" aria-label={t.tool.color}>
      {onNone && <button type="button" role="radio" aria-label={t.tool.sameColor} title={t.tool.sameColor} aria-checked={!value} className="swatch swatch-none" onClick={onNone} />}
      {colors.map((c, i) => (
        <button
          key={i}
          type="button"
          role="radio"
          aria-label={`${t.tool.color} ${i + 1}`}
          aria-checked={!!value && c.every((v, k) => v === value[k])}
          className="swatch"
          style={{ background: `rgb(${c.map((v) => v * 255).join(" ")})` }}
          onClick={() => onPick([...c])}
        />
      ))}
      <input
        type="color"
        role="radio"
        aria-label={t.tool.anyColor}
        aria-checked={own}
        title={t.tool.anyColor}
        className={`swatch swatch-any${own ? " own" : ""}`}
        value={toHex(value ?? [0, 0, 0])}
        onClick={() => (picking.current = false)}
        onChange={(e) => {
          onPick(fromHex(e.target.value), picking.current);
          picking.current = true;
        }}
      />
    </div>
  );
}

function TextBox({ label, hint, value, wide, onDone }: { label: string; hint?: string; value: string; wide?: boolean; onDone: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      className={`input tool-input${wide ? " wide" : ""}`}
      aria-label={label}
      title={label}
      placeholder={hint ?? label}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onDone(text)}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

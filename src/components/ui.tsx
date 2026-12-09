/** 작은 공용 조각: 아이콘 단추, 구분선, 팝오버 메뉴. */
import { type LucideIcon } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

export function IconButton({
  icon: Icon,
  label,
  title,
  onClick,
  disabled,
  pressed,
  showLabel,
  variant,
}: {
  icon: LucideIcon;
  label: string;
  title?: string;
  onClick?: () => void;
  disabled?: boolean;
  pressed?: boolean;
  showLabel?: boolean;
  variant?: "primary";
}) {
  return (
    <button
      type="button"
      className={`btn${showLabel ? " btn-labeled" : ""}${variant ? ` btn-${variant}` : ""}`}
      aria-label={label}
      aria-pressed={pressed}
      title={title ?? label}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon className="icon" strokeWidth={1.75} aria-hidden />
      {showLabel && <span>{label}</span>}
    </button>
  );
}

export const Divider = () => <span className="divider" aria-hidden />;

export interface MenuItem {
  label: string;
  hint?: string;
  icon?: LucideIcon;
  onSelect?: () => void;
  disabled?: boolean;
  danger?: boolean;
}

export type MenuEntry = MenuItem | { heading: string } | "-";

/** 화면 좌표 (x, y) 에 뜨는 메뉴. 밖을 누르거나 Esc 를 누르면 닫힌다. */
export function Menu({ x, y, entries, onClose }: { x: number; y: number; entries: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setPos({
      left: Math.min(x, window.innerWidth - r.width - 8),
      top: Math.min(y, window.innerHeight - r.height - 8),
    });
    ref.current!.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [x, y]);

  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = [...ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [onClose]);

  return (
    <div ref={ref} className="menu" role="menu" style={pos}>
      {entries.map((e, i) =>
        e === "-" ? (
          <div key={i} className="menu-sep" />
        ) : "heading" in e ? (
          <div key={i} className="menu-heading">
            {e.heading}
          </div>
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            className={`menu-item${e.danger ? " danger" : ""}`}
            disabled={e.disabled}
            onClick={() => {
              onClose();
              e.onSelect?.();
            }}
          >
            {e.icon ? <e.icon className="icon" strokeWidth={1.75} aria-hidden /> : <span className="icon" />}
            <span className="menu-label">{e.label}</span>
            {e.hint && <kbd>{e.hint}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}

/** 오른쪽에서 열리는 작업 패널 */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <aside className="sheet" role="dialog" aria-label={title}>
      <header className="sheet-head">
        <h2>{title}</h2>
      </header>
      <div className="sheet-body">{children}</div>
    </aside>
  );
}

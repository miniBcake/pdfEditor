/** 열린 문서 탭. 문서가 둘 이상일 때만 보인다. */
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { t } from "../i18n/ko";

export function TabBar({ tabs, active, onPick, onClose }: {
  tabs: { id: number; title: string; path: string | null; dirty: boolean }[];
  active: number | null;
  onPick: (id: number) => void;
  onClose: (id: number) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bar.current?.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  return (
    <div ref={bar} className="tabbar" role="tablist" aria-label={t.tabs.label} onWheel={(e) => bar.current?.scrollBy({ left: e.deltaY })}>
      {tabs.map((x) => (
        <div key={x.id} className={`tab${x.id === active ? " active" : ""}`} onAuxClick={(e) => e.button === 1 && onClose(x.id)}>
          <button type="button" role="tab" aria-selected={x.id === active} className="tab-name" title={x.path ?? x.title} onClick={() => onPick(x.id)}>
            <span>{x.title}</span>
            {x.dirty && <span className="dirty-dot" aria-label="저장 안 됨" />}
          </button>
          <button type="button" className="tab-close" aria-label={t.tabs.close(x.title)} onClick={() => onClose(x.id)}>
            <X className="icon" strokeWidth={2} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}

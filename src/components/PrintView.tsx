/** 인쇄: 페이지를 인쇄용 해상도로 그린 그림을 문서 끝에 붙이고, 인쇄 대화상자가 닫히면 걷어 낸다. */
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { config } from "../config";
import { api, displaySize, type Page } from "../lib/api";

export function PrintView({ pages, onDone }: { pages: Page[]; onDone: () => void }) {
  useEffect(() => {
    let cancelled = false;
    const imgs = [...document.querySelectorAll<HTMLImageElement>(".print-root img")];
    const after = () => onDone();
    window.addEventListener("afterprint", after, { once: true });
    Promise.all(imgs.map((i) => i.decode().catch(() => undefined))).then(() => {
      if (!cancelled) window.print();
    });
    return () => {
      cancelled = true;
      window.removeEventListener("afterprint", after);
    };
  }, [onDone]);

  return createPortal(
    <div className="print-root" aria-hidden>
      {pages.map((p) => {
        const [w, h] = displaySize(p);
        return (
          <div key={p.id} className={`print-page${w > h ? " landscape" : ""}`}>
            <img src={api.pageUrl(p, config.printDpi / 72)} alt="" />
          </div>
        );
      })}
    </div>,
    document.body,
  );
}

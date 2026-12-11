/** 열린 문서 하나 = 탭 하나. 안 보이는 탭은 이 값만 남고 화면(DOM · 그림)은 남지 않는다. */
import type { Place, ZoomMode } from "../components/Viewer";
import { config } from "../config";
import { t } from "../i18n/ko";
import type { Hit } from "../lib/api";
import * as H from "./history";

export interface FindState {
  open: boolean;
  query: string;
  hits: Hit[];
  index: number;
}
export const noFind: FindState = { open: false, query: "", hits: [], index: -1 };

export interface Tab {
  id: number;
  doc: H.Doc;
  /** 저장할 파일. 이미지 · Office 에서 만든 문서면 null (저장할 때 이름을 묻는다) */
  path: string | null;
  /** 연 파일. 같은 파일을 또 열면 이 탭으로 간다 */
  opened: string;
  name: string;
  folder: string;
  locked: boolean;
  signed: boolean;
  selected: ReadonlySet<string>;
  current: number;
  zoom: ZoomMode;
  organizing: boolean;
  find: FindState;
  /** 이 문서가 연 원본들. 탭을 닫을 때 함께 닫는다 (고쳐 쓰는 값) */
  srcs: Set<number>;
  /** 보던 자리 (뷰어가 고쳐 쓰는 값) */
  place: Place;
}

let seq = 0;
export function newTab(init: Pick<Tab, "doc" | "path" | "opened" | "name" | "folder" | "locked" | "signed" | "srcs">): Tab {
  return { ...init, id: ++seq, selected: new Set(), current: 0, zoom: "auto", organizing: false, find: noFind, place: { row: 0, frac: 0, vy: config.pageGap } };
}

export const titleOf = (tab: Tab) => tab.path?.split(/[\\/]/).pop() ?? `${tab.name || t.untitled}.pdf`;
export const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** 닫은 뒤 보여 줄 탭: 오른쪽, 없으면 왼쪽 */
export function neighbor(tabs: { id: number }[], id: number): number | null {
  const i = tabs.findIndex((x) => x.id === id);
  return tabs[i + 1]?.id ?? tabs[i - 1]?.id ?? null;
}

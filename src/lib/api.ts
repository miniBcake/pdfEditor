/** Rust 쪽 명령과 페이지 그림 주소. 브라우저에서 화면만 볼 때(개발용)는 dev/mock 으로 바꿔 끼운다. */
import { getVersion } from "@tauri-apps/api/app";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";

export type Rot = 0 | 90 | 180 | 270;
/** 편집기에서 돌리기 전 쪽에 대한 비율 [x0, y0, x1, y1], 왼쪽 위가 0 */
export type Rect = [number, number, number, number];
export type Color = [number, number, number];
export type FieldKind = "text" | "multiline" | "check" | "choice";

/** 쪽에 덧붙인 것. turn = 놓을 때 보던 편집기 회전 (그 방향에서 글이 바로 선다) */
export type Item = { id: string } & (
  | { type: "highlight"; rects: Rect[]; color: Color }
  | { type: "note"; rect: Rect; text: string }
  | { type: "text"; rect: Rect; text: string; size: number; color: Color; turn: Rot; /** 깔린 글꼴 이름. 없으면 기본 글꼴 */ font?: string }
  | { type: "image"; rect: Rect; png: string; turn: Rot }
  | { type: "field"; rect: Rect; name: string; kind: FieldKind; value: string; options: string[]; turn: Rot }
);

/** 편집 중인 문서의 한 쪽 */
export interface Page {
  /** 화면 목록용 고유 키 */
  id: string;
  src: number;
  index: number;
  rot: Rot;
  /** 원본 크기 pt (원본에 적힌 회전 반영, 편집기 회전 미반영) */
  w: number;
  h: number;
  /** 글자 · 그림을 고친 쪽이면 원래 쪽 (링크 · 주석 · 양식은 원래 쪽의 것을 쓴다) */
  from?: { src: number; index: number };
  /** 지운 주석 (원래 쪽의 annot 번호) */
  drop?: number[];
  items?: Item[];
  /** 채운 양식 값: annot 번호 → 값 (체크는 "on" 또는 "") */
  fields?: Record<number, string>;
}

export interface Opened {
  src: number;
  sizes: [number, number][];
  /** 암호를 넣어 연 문서 */
  locked: boolean;
  /** 전자서명이 있는 문서 */
  signed: boolean;
}

export interface LinkInfo {
  annot: number;
  rect: Rect;
  page: number | null;
  url: string | null;
}

export interface NoteInfo {
  annot: number;
  rect: Rect;
  text: string;
}

export interface FieldInfo {
  annot: number;
  rect: Rect;
  kind: "text" | "multiline" | "check" | "radio" | "choice";
  name: string;
  value: string;
  options: string[];
}

export interface PageInfo {
  links: LinkInfo[];
  notes: NoteInfo[];
  fields: FieldInfo[];
}

export interface ImageInfo {
  object: number;
  rect: Rect;
}

export type Edit =
  | { type: "text"; rect: Rect; old: string; new: string; /** 비우면 원래 글꼴 · 색대로 */ font?: string; color?: Color }
  | { type: "moveImage"; object: number; rect: Rect }
  | { type: "replaceImage"; object: number; path: string }
  | { type: "removeImage"; object: number }
  | { type: "dropAnnot"; annot: number };

export type Shrink = "lossless" | "normal" | "small";

export interface SaveOptions {
  outline?: Bookmark[];
  /** keep = 원래 걸려 있던 암호 · 제한 그대로 */
  lock?: "keep" | "none" | { set: string };
  shrink?: Shrink;
  /** 일부만 떼어 내는 저장 (첨부 파일은 넣지 않는다) */
  part?: boolean;
}

export interface ImageOptions {
  dpi: number;
  /** JPG 품질. null 이면 PNG */
  quality: number | null;
}

export interface OfficeApps {
  word: boolean;
  excel: boolean;
  powerpoint: boolean;
}

export interface Picture {
  png: string;
  w: number;
  h: number;
}

export interface Hit {
  row: number;
  rect: [number, number, number, number];
}

export interface TextRun {
  text: string;
  /** 원본 방향(편집기 회전 전) 페이지에 대한 비율 */
  rect: [number, number, number, number];
  /** 위에서 아래로 쓴 줄 (바인더 책등 등) */
  vertical: boolean;
}

/** 목차 한 항목. 읽을 때 index 는 원본 쪽 번호, 저장할 때는 새 파일의 쪽 번호(0부터) */
export interface Bookmark {
  title: string;
  index: number | null;
  children: Bookmark[];
}

export interface EngineError {
  kind: "needPassword" | "wrongPassword" | "invalid" | "empty" | "io" | "pdf" | "notEditable" | "restricted" | "blocked" | "office" | "internal";
  detail?: string;
}

export function isEngineError(e: unknown): e is EngineError {
  return typeof e === "object" && e !== null && "kind" in e;
}

export function displaySize(p: Page): [number, number] {
  return p.rot % 180 ? [p.h, p.w] : [p.w, p.h];
}

/** 화면에 그릴 쪽 크기 (실제 픽셀, 정수). 엔진도 폭 W / 쪽 폭 배율로 그려 같은 크기를 낸다:
 *  그림을 늘이거나 줄이지 않고 1:1 로 놓아야 글자가 흐려지지 않는다. */
export function pagePixels(p: Page, pxPerPt: number): { w: number; h: number; scale: number } {
  const [dw, dh] = displaySize(p);
  const w = Math.max(1, Math.round(dw * pxPerPt));
  const scale = w / dw;
  return { w, h: Math.max(1, Math.round(dh * scale)), scale };
}

const key = (p: Page) => ({ src: p.src, index: p.index, rot: p.rot });

/** 링크 · 주석 · 양식을 읽을 쪽 */
export const originOf = (p: Page) => p.from ?? { src: p.src, index: p.index };
const originKey = (p: Page) => ({ ...originOf(p), rot: 0 });

const spec = (p: Page) => ({
  ...key(p),
  from: p.from ? [p.from.src, p.from.index] : null,
  drop: p.drop ?? [],
  items: p.items ?? [],
  fields: Object.entries(p.fields ?? {}).map(([annot, value]) => ({ annot: Number(annot), value })),
});

/** 그림으로만 그리면 빠지는 것(덧붙인 것 · 채운 값)이 있는 쪽 */
export const isMarked = (p: Page) => !!p.items?.length || Object.keys(p.fields ?? {}).length > 0;

export interface Api {
  openFile(path: string, password?: string): Promise<Opened>;
  closeSources(srcs: number[]): Promise<void>;
  findText(pages: Page[], query: string): Promise<Hit[]>;
  pageText(page: Page): Promise<TextRun[]>;
  outline(src: number): Promise<Bookmark[]>;
  pageInfo(page: Page): Promise<PageInfo>;
  pageImages(page: Page): Promise<ImageInfo[]>;
  /** 쪽 내용을 고친 새 한 쪽짜리 원본 */
  editPage(page: Page, edit: Edit): Promise<Opened>;
  /** 이 PC 에 깔린, 문서에 넣을 수 있는 글꼴 이름 */
  fontNames(): Promise<string[]>;
  /** 저장한 파일 크기(바이트)를 돌려준다 */
  savePdf(pages: Page[], options: SaveOptions, path: string): Promise<number>;
  /** 덧붙인 것까지 그려 넣은 임시 문서 (인쇄 · 그림 내보내기용) */
  compose(pages: Page[]): Promise<Opened>;
  saveDocx(pages: Page[], path: string): Promise<void>;
  officeApps(): Promise<OfficeApps>;
  exportImage(page: Page, options: ImageOptions, path: string): Promise<void>;
  /** 원래 쪽의 annot 번째 링크를 연다 (주소는 엔진이 다시 읽어 검사한다) */
  openUrl(page: Page, annot: number): Promise<void>;
  readPicture(path: string): Promise<Picture>;
  version(): Promise<string>;
  /** 정보 창: 설치 폴더의 licenses 폴더 또는 GitHub 저장소 */
  openLink(kind: "licenses" | "github"): Promise<void>;
  launchFiles(): Promise<string[]>;
  /** PDF 기본 앱이 이 앱인지. 설치된 앱이 아니면 null */
  defaultApp(): Promise<boolean | null>;
  /** 윈도우의 기본 앱 설정 화면 */
  openDefaultApps(): Promise<void>;
  pathsExist(paths: string[]): Promise<boolean[]>;
  /** scale = 1pt 당 실제 픽셀. lcd = 화면에 1:1 로 놓을 그림 (글자를 ClearType 처럼) */
  pageUrl(page: Page, scale: number, lcd?: boolean): string;
}

const tauriApi: Api = {
  openFile: (path, password) => invoke("open_file", { path, password }),
  closeSources: (srcs) => invoke("close_sources", { srcs }),
  findText: (pages, query) => invoke("find_text", { pages: pages.map(key), query }),
  pageText: (page) => invoke("page_text", { page: key(page) }),
  outline: (src) => invoke("outline", { src }),
  pageInfo: (page) => invoke("page_info", { page: originKey(page) }),
  pageImages: (page) => invoke("page_images", { page: key(page) }),
  fontNames: () => invoke("font_names"),
  editPage: (page, edit) => invoke("edit_page", { page: { ...key(page), rot: 0 }, edit }),
  savePdf: (pages, options, path) => invoke("save_pdf", { pages: pages.map(spec), options, path }),
  compose: (pages) => invoke("compose", { pages: pages.map(spec) }),
  saveDocx: (pages, path) => invoke("save_docx", { pages: pages.map(spec), path }),
  officeApps: () => invoke("office_apps"),
  exportImage: (page, options, path) => invoke("export_image", { page: key(page), options, path }),
  openUrl: (page, annot) => invoke("open_url", { page: originKey(page), annot }),
  readPicture: (path) => invoke("read_picture", { path }),
  version: () => getVersion(),
  openLink: (kind) => invoke("open_link", { kind }),
  launchFiles: () => invoke("launch_files"),
  defaultApp: () => invoke("default_app"),
  openDefaultApps: () => invoke("open_default_apps"),
  pathsExist: (paths) => invoke("paths_exist", { paths }),
  // convertFileSrc 는 경로 전체를 인코딩해 '/' 가 '%2F' 가 되므로 앞부분(http://page.localhost/)만 빌려 쓴다
  pageUrl: (p, scale, lcd) => `${pageBase}${p.src}/${p.index}/${p.rot}/${scale}${lcd ? "/lcd" : ""}`,
};

const pageBase = isTauri() ? convertFileSrc("", "page") : "";

export let api: Api = tauriApi;

/** 개발 중 브라우저에서 열었을 때만 가짜 엔진 · 가짜 창 기능을 쓴다. 배포 빌드에는 들어가지 않는다. */
export async function initApi() {
  if (import.meta.env.DEV && !isTauri()) {
    const mock = await import("../dev/mock");
    api = mock.mockApi;
    const { setPlatform } = await import("./platform");
    setPlatform(mock.mockPlatform);
  }
}

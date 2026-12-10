/** Rust 쪽 명령과 페이지 그림 주소. 브라우저에서 화면만 볼 때(개발용)는 dev/mock 으로 바꿔 끼운다. */
import { getVersion } from "@tauri-apps/api/app";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";

export type Rot = 0 | 90 | 180 | 270;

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
}

export interface Opened {
  src: number;
  sizes: [number, number][];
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
  kind: "needPassword" | "wrongPassword" | "invalid" | "empty" | "io" | "pdf" | "internal";
  detail?: string;
}

export function isEngineError(e: unknown): e is EngineError {
  return typeof e === "object" && e !== null && "kind" in e;
}

export function displaySize(p: Page): [number, number] {
  return p.rot % 180 ? [p.h, p.w] : [p.w, p.h];
}

const key = (p: Page) => ({ src: p.src, index: p.index, rot: p.rot });

export interface Api {
  openFile(path: string, password?: string): Promise<Opened>;
  closeSources(srcs: number[]): Promise<void>;
  findText(pages: Page[], query: string): Promise<Hit[]>;
  pageText(page: Page): Promise<TextRun[]>;
  outline(src: number): Promise<Bookmark[]>;
  savePdf(pages: Page[], outline: Bookmark[], path: string, password?: string): Promise<void>;
  exportPng(page: Page, dpi: number, path: string): Promise<void>;
  version(): Promise<string>;
  /** 정보 창: 설치 폴더의 licenses 폴더 또는 GitHub 저장소 */
  openLink(kind: "licenses" | "github"): Promise<void>;
  launchFiles(): Promise<string[]>;
  pathsExist(paths: string[]): Promise<boolean[]>;
  /** scale = 1pt 당 실제 픽셀 */
  pageUrl(page: Page, scale: number): string;
}

const tauriApi: Api = {
  openFile: (path, password) => invoke("open_file", { path, password }),
  closeSources: (srcs) => invoke("close_sources", { srcs }),
  findText: (pages, query) => invoke("find_text", { pages: pages.map(key), query }),
  pageText: (page) => invoke("page_text", { page: key(page) }),
  outline: (src) => invoke("outline", { src }),
  savePdf: (pages, outline, path, password) => invoke("save_pdf", { pages: pages.map(key), outline, path, password }),
  exportPng: (page, dpi, path) => invoke("export_png", { page: key(page), dpi, path }),
  version: () => getVersion(),
  openLink: (kind) => invoke("open_link", { kind }),
  launchFiles: () => invoke("launch_files"),
  pathsExist: (paths) => invoke("paths_exist", { paths }),
  // convertFileSrc 는 경로 전체를 인코딩해 '/' 가 '%2F' 가 되므로 앞부분(http://page.localhost/)만 빌려 쓴다
  pageUrl: (p, scale) => `${pageBase}${p.src}/${p.index}/${p.rot}/${scale}`,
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

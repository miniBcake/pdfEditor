/** 창 · 대화상자 · 설정 저장 같은 운영체제 기능. */
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, message, open, save } from "@tauri-apps/plugin-dialog";
import { load } from "@tauri-apps/plugin-store";
import { config, openableExtensions } from "../config";
import { t } from "../i18n/ko";

export type DropEvent =
  | { type: "over"; x: number; y: number; count: number }
  | { type: "drop"; x: number; y: number; paths: string[] }
  | { type: "leave" };

export interface Platform {
  pickFiles(title: string, defaultPath?: string): Promise<string[]>;
  pickSave(title: string, defaultPath: string, kind?: "pdf" | "docx"): Promise<string | null>;
  pickImage(title: string, defaultPath?: string): Promise<string | null>;
  pickFolder(title: string, defaultPath?: string): Promise<string | null>;
  confirmUnsaved(name: string): Promise<"save" | "discard" | "cancel">;
  confirm(text: string): Promise<boolean>;
  /** PDF 기본 앱으로 설정할지 묻는다. '다시 묻지 않기' 를 고른 뒤로는 묻지 않고 false */
  offerDefaultApp(): Promise<boolean>;
  error(text: string, detail?: string): Promise<void>;
  getRecent(): Promise<string[]>;
  setRecent(paths: string[]): Promise<void>;
  setTitle(title: string): void;
  /** 창 닫기 요청 (저장 확인을 거친다) */
  close(): void;
  /** handler 가 false 를 돌려주면 창을 닫지 않는다 */
  onCloseRequested(handler: () => Promise<boolean>): void;
  onFileDrop(cb: (e: DropEvent) => void): void;
  /** 이미 떠 있는데 파일을 또 열었을 때 */
  onOpenFiles(cb: (paths: string[]) => void): void;
}

const store = () => load(config.settingsFile, { autoSave: true, defaults: {} });

const tauriPlatform: Platform = {
  async pickFiles(title, defaultPath) {
    const r = await open({
      title,
      defaultPath,
      multiple: true,
      filters: [
        { name: t.dialog.openFilter, extensions: openableExtensions() },
        { name: t.dialog.pdfFilter, extensions: [...config.pdfExtensions] },
      ],
    });
    return r ?? [];
  },
  pickSave: (title, defaultPath, kind = "pdf") =>
    save({ title, defaultPath, filters: [kind === "docx" ? { name: t.dialog.wordFilter, extensions: ["docx"] } : { name: t.dialog.pdfFilter, extensions: [...config.pdfExtensions] }] }),
  pickImage: (title, defaultPath) => open({ title, defaultPath, filters: [{ name: t.dialog.imageFilter, extensions: [...config.imageExtensions] }] }),
  async pickFolder(title, defaultPath) {
    return open({ title, defaultPath, directory: true });
  },
  async confirmUnsaved(name) {
    const r = await message(t.dialog.unsaved(name), {
      title: t.appName,
      kind: "warning",
      buttons: { yes: t.dialog.save, no: t.dialog.discard, cancel: t.dialog.cancel },
    });
    return r === t.dialog.save || r === "Yes" ? "save" : r === t.dialog.discard || r === "No" ? "discard" : "cancel";
  },
  confirm: (text) => ask(text, { title: t.appName, kind: "warning" }),
  async offerDefaultApp() {
    const s = await store();
    if ((await s.get<boolean>("askDefaultApp")) === false) return false;
    const d = t.defaultApp;
    const r = await message(d.ask, { title: t.appName, kind: "info", buttons: { yes: d.set, no: d.never, cancel: d.later } });
    if (r === d.never || r === "No") await s.set("askDefaultApp", false);
    return r === d.set || r === "Yes";
  },
  async error(text, detail) {
    await message(detail ? `${text}\n\n${detail}` : text, { title: t.error.title, kind: "error" });
  },
  async getRecent() {
    return ((await (await store()).get<string[]>("recent")) ?? []).slice(0, config.recentMax);
  },
  async setRecent(paths) {
    await (await store()).set("recent", paths.slice(0, config.recentMax));
  },
  setTitle(title) {
    void getCurrentWindow().setTitle(title);
  },
  close() {
    void getCurrentWindow().close();
  },
  onCloseRequested(handler) {
    const win = getCurrentWindow();
    void win.onCloseRequested(async (e) => {
      e.preventDefault();
      if (await handler()) await win.destroy();
    });
  },
  onFileDrop(cb) {
    void getCurrentWebview().onDragDropEvent(({ payload }) => {
      const dpr = window.devicePixelRatio || 1;
      if (payload.type === "enter" || payload.type === "over") {
        const count = payload.type === "enter" ? payload.paths.length : -1;
        cb({ type: "over", x: payload.position.x / dpr, y: payload.position.y / dpr, count });
      } else if (payload.type === "drop") {
        cb({ type: "drop", x: payload.position.x / dpr, y: payload.position.y / dpr, paths: payload.paths });
      } else {
        cb({ type: "leave" });
      }
    });
  },
  onOpenFiles(cb) {
    void listen<string[]>("open-files", ({ payload }) => cb(payload));
  },
};

export let platform: Platform = tauriPlatform;

export function setPlatform(p: Platform) {
  platform = p;
}

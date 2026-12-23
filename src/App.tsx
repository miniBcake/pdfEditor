import {
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  BookmarkPlus,
  Copy,
  FileCheck,
  FileOutput,
  FilePlus2,
  FileType,
  FolderOpen,
  Highlighter,
  ImageDown,
  Info,
  LayoutGrid,
  Lock,
  LockOpen,
  LogOut,
  Printer,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  Search,
  Shrink as ShrinkIcon,
  Trash2,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Fragment, type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CommandBar } from "./components/CommandBar";
import { ExtractSheet, ImageSheet, ShrinkSheet, SignSheet } from "./components/ExportSheets";
import { fitText, type MarkContext } from "./components/MarkLayer";
import { FindBar, Toast, ZoomBar } from "./components/Overlays";
import { Outline, type OutlineHandle } from "./components/Outline";
import { AboutSheet, EmptyState, PasswordPrompt, PasswordSaveSheet, SplitSheet, type SplitPlan } from "./components/Panels";
import { PrintView } from "./components/PrintView";
import { TabBar } from "./components/TabBar";
import { Thumbnails } from "./components/Thumbnails";
import { ToolBar } from "./components/ToolBar";
import { Menu, type MenuEntry, type MenuItem } from "./components/ui";
import { Viewer, type ViewerHandle } from "./components/Viewer";
import { config, isImage, isOpenable, isPdf, setOffice } from "./config";
import { t } from "./i18n/ko";
import {
  api,
  displaySize,
  type Edit,
  type ImageOptions,
  isEngineError,
  isMarked,
  type Item,
  type LinkInfo,
  type OfficeApps,
  originOf,
  type Page,
  type Picture,
  type Rect,
  type SaveOptions,
  type Shrink,
} from "./lib/api";
import { forget } from "./lib/pageCache";
import { platform } from "./lib/platform";
import { type Command, commandFor, shortcuts } from "./shortcuts";
import * as H from "./state/history";
import { annotNow, boxAt, dropItem, type MarkStyle, newItemId, type Pick, putItem, type Tool } from "./state/marks";
import * as O from "./state/outline";
import { type FindState, neighbor, newTab, noFind, samePath, type Tab, titleOf } from "./state/tabs";

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const stem = (p: string) => baseName(p).replace(/\.[^.]+$/, "");
const dirName = (p: string) => p.slice(0, Math.max(0, p.length - baseName(p).length - 1));
const join = (dir: string, name: string) => (dir ? `${dir}\\${name}` : name);
const key = (cmd: Command) => shortcuts[cmd][0].replace("Arrow", "");

function errorText(e: unknown) {
  if (isEngineError(e)) return t.error.kinds[e.kind] ?? e.detail ?? e.kind;
  return String(e);
}

const sizeText = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`);

type SheetName = "extract" | "image" | "split" | "shrink" | "password" | "sign" | "about";

const noPages: Page[] = [];
const blank = { selected: new Set<string>() as ReadonlySet<string>, current: 0, organizing: false, find: noFind };

export default function App() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [effectiveZoom, setEffectiveZoom] = useState(1);
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [side, setSide] = useState<"pages" | "outline">("pages");
  const [prompt, setPrompt] = useState<{ name: string; wrong: boolean; resolve: (pw: string | null) => void } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ row: number | null; text: string | null } | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const [printing, setPrinting] = useState<{ pages: Page[]; done: () => void } | null>(null);
  const [office, setOfficeApps] = useState<OfficeApps>({ word: false, excel: false, powerpoint: false });
  const [tool, setTool] = useState<Tool | null>(null);
  const [style, setStyle] = useState<MarkStyle>({
    highlight: [...config.highlightColors[0]],
    text: [...config.textColors[0]],
    size: config.textSize,
    font: "",
    editFont: "",
    editColor: null,
    kind: "text",
  });
  const [picked, setPicked] = useState<Pick | null>(null);
  const [signature, setSignature] = useState<Picture | null>(null);

  const viewer = useRef<ViewerHandle>(null);
  const outlineBox = useRef<OutlineHandle>(null);
  const anchorRow = useRef<number | null>(null);
  const toastTimer = useRef(0);
  const pending = useRef<number | null>(null); // 화면이 다시 그려진 뒤 이동할 페이지
  const opening = useRef<Promise<void>>(Promise.resolve()); // 여는 일은 한 번에 하나씩 (암호 창이 겹치지 않게)
  const editing = useRef(false);
  // 기다렸다 이어지는 일이 옛 상태를 보지 않게, 늘 마지막 값
  const now = useRef({ tabs, active });
  now.current = { tabs, active };

  const tab = tabs.find((x) => x.id === active) ?? null;
  const pages = tab?.doc.pages ?? noPages;
  const { selected, current, organizing, find } = tab ?? blank;
  const doc = tab?.doc ?? H.emptyDoc;
  const hasDoc = tab !== null;
  const title = tab ? titleOf(tab) : t.appName;

  const tabOf = (id: number) => now.current.tabs.find((x) => x.id === id);
  const patch = (id: number | null, change: Partial<Tab> | ((x: Tab) => Partial<Tab>)) =>
    setTabs((list) => list.map((x) => (x.id === id ? { ...x, ...(typeof change === "function" ? change(x) : change) } : x)));
  const setDoc = (fn: (d: H.Doc) => H.Doc) => patch(active, (x) => ({ doc: fn(x.doc) }));
  const setSelected = (s: ReadonlySet<string>) => patch(active, { selected: s });
  const setFind = (fn: (f: FindState) => FindState) => patch(active, (x) => ({ find: fn(x.find) }));
  const setZoom = (zoom: Tab["zoom"]) => patch(active, { zoom });
  const setCurrent = useCallback((row: number) => patch(now.current.active, { current: row }), []); // eslint-disable-line react-hooks/exhaustive-deps

  const activate = (id: number) => {
    if (id === now.current.active) return;
    now.current.active = id;
    setActive(id);
    setPicked(null);
    setSheet(null);
    anchorRow.current = null;
    pending.current = null;
  };

  // ── 알림 ──
  const notify = useCallback((text: string, stay = false) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    if (!stay) toastTimer.current = window.setTimeout(() => setToast(null), config.toastMs);
  }, []);

  /** 오래 걸리면 알림을 띄우고, 실패하면 까닭을 보여 준 뒤 null */
  const work = async <T,>(failed: string, fn: () => Promise<T>, text: string = t.toast.working): Promise<T | null> => {
    const timer = window.setTimeout(() => notify(text, true), 400);
    try {
      return await fn();
    } catch (e) {
      if (isEngineError(e) && e.kind === "notEditable") notify(errorText(e));
      else await platform.error(failed, errorText(e));
      return null;
    } finally {
      clearTimeout(timer);
      setToast((x) => (x === text ? null : x));
    }
  };

  // ── 기본 앱 ──
  const openDefaultApps = () =>
    api.openDefaultApps().then(
      () => notify(t.defaultApp.how),
      (e) => platform.error(t.defaultApp.failed, errorText(e)),
    );
  const setDefaultApp = async () => ((await api.defaultApp().catch(() => null)) ? notify(t.defaultApp.already) : openDefaultApps());

  // ── 편집 적용 ──
  const noHits = (f: FindState): FindState => ({ ...f, hits: [], index: -1, query: "" });
  const apply = (next: Page[], opts: { select?: string[]; goto?: number } = {}) => {
    patch(active, (x) => ({ doc: H.commit(x.doc, next), selected: new Set(opts.select ?? []), find: noHits(x.find) }));
    if (opts.goto !== undefined) pending.current = opts.goto;
  };

  /** 쪽 하나에 덧붙이거나 값을 채운다 */
  const change = (page: string, fn: (p: Page) => Page, more = false) => setDoc((d) => (more ? H.amend : H.commit)(d, H.update(d.pages, page, fn)));

  /** 뷰어가 다시 나타날 때 볼 쪽 */
  const aim = (row: number) => tab && Object.assign(tab.place, { row, frac: 0, vy: config.pageGap });

  useEffect(() => {
    if (pending.current === null) return;
    const row = pending.current;
    pending.current = null;
    if (organizing) aim(row);
    requestAnimationFrame(() => viewer.current?.goto(row));
  }, [pages]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 선택한 페이지, 없으면 지금 보고 있는 페이지 (행 번호, 문서 순서) */
  const targets = (): number[] => {
    const rows = pages.flatMap((p, i) => (selected.has(p.id) ? [i] : []));
    return rows.length ? rows : hasDoc ? [Math.min(current, pages.length - 1)] : [];
  };

  // ── 파일 ──
  const askPassword = (name: string, wrong: boolean) =>
    new Promise<string | null>((resolve) => setPrompt({ name, wrong, resolve }));

  interface Loaded {
    path: string;
    src: number;
    pages: Page[];
    outline: O.Mark[];
    locked: boolean;
    signed: boolean;
  }

  const loadFile = async (path: string): Promise<Loaded | null> => {
    let password: string | undefined;
    for (;;) {
      try {
        if (!isPdf(path) && !isImage(path)) notify(t.tabs.opening, true); // Office 는 바꾸는 데 몇 초 걸린다
        const o = await api.openFile(path, password);
        // 목차를 못 읽어도 문서는 연다
        const outline = await api.outline(o.src).then((b) => O.fromFile(o.src, b), () => []);
        const pages = o.sizes.map(([w, h], index) => ({ id: `${o.src}:${index}`, src: o.src, index, rot: 0 as const, w, h }));
        return { path, src: o.src, pages, outline, locked: o.locked, signed: o.signed };
      } catch (e) {
        if (isEngineError(e) && (e.kind === "needPassword" || e.kind === "wrongPassword")) {
          const pw = await askPassword(baseName(path), e.kind === "wrongPassword");
          setPrompt(null);
          if (pw === null) return null;
          password = pw;
          continue;
        }
        await platform.error(t.error.open(baseName(path)), errorText(e));
        return null;
      } finally {
        setToast((x) => (x === t.tabs.opening ? null : x));
      }
    }
  };

  const addRecent = async (paths: string[]) => {
    const old = await platform.getRecent();
    const next = [...paths, ...old.filter((p) => !paths.some((q) => samePath(p, q)))].slice(0, config.recentMax);
    await platform.setRecent(next);
    setRecent(next);
  };

  const inTurn = (fn: () => Promise<void>) => (opening.current = opening.current.then(fn, fn));

  /** 파일마다 새 탭으로. 이미지는 모아서 한 문서로, 이미 열린 파일은 그 탭으로 간다. */
  const openPaths = (paths: string[]) =>
    inTurn(async () => {
      const files = paths.filter(isOpenable);
      const pictures = files.filter(isImage);
      const groups = [...files.filter((p) => !isImage(p)).map((p) => [p]), ...(pictures.length ? [pictures] : [])];
      let first: number | null = null;
      for (const group of groups) {
        const open = now.current.tabs.find((x) => samePath(x.path ?? x.opened, group[0]));
        if (open) {
          first ??= open.id;
          continue;
        }
        const loaded: Loaded[] = [];
        for (const path of group) {
          const l = await loadFile(path);
          if (l) loaded.push(l);
        }
        if (!loaded.length) continue;
        const { path } = loaded[0];
        const pdf = isPdf(path);
        const next = newTab({
          doc: H.load(loaded.flatMap((l) => l.pages), loaded.flatMap((l) => l.outline), !pdf),
          path: pdf ? path : null,
          opened: path,
          name: stem(path),
          folder: dirName(path),
          locked: loaded.some((l) => l.locked),
          signed: loaded.some((l) => l.signed),
          srcs: new Set(loaded.map((l) => l.src)),
        });
        setTabs((list) => [...list, next]);
        now.current.tabs = [...now.current.tabs, next]; // 같은 묶음에 같은 파일이 또 있을 때
        if (pdf) void addRecent([path]);
        // 첫 문서는 나머지를 여는 동안 바로 보여 준다
        if (first === null) activate(next.id);
        first ??= next.id;
      }
      if (first !== null) activate(first);
    });

  /** 지금 문서의 at 쪽 앞에 (없으면 끝에) 끼워 넣는다 */
  const addPaths = (paths: string[], at?: number) => {
    const id = active;
    return inTurn(async () => {
      const loaded: Loaded[] = [];
      for (const path of paths.filter(isOpenable)) {
        const l = await loadFile(path);
        if (l) loaded.push(l);
      }
      if (!loaded.length) return;
      const into = id === null ? undefined : tabOf(id);
      if (!into) return api.closeSources(loaded.map((l) => l.src)); // 그새 탭을 닫았다
      loaded.forEach((l) => into.srcs.add(l.src));
      const added = loaded.flatMap((l) => l.pages);
      const row = Math.min(at ?? into.doc.pages.length, into.doc.pages.length);
      if (id === now.current.active) pending.current = row;
      patch(id, (x) => ({
        // 끼운 파일의 목차는 목차 맨 끝에 붙인다
        doc: H.commit(x.doc, H.insert(x.doc.pages, row, added), [...x.doc.outline, ...loaded.flatMap((l) => l.outline)]),
        selected: new Set(added.map((p) => p.id)),
        find: noHits(x.find),
        locked: x.locked || loaded.some((l) => l.locked),
        signed: x.signed || loaded.some((l) => l.signed),
      }));
      notify(t.toast.added(added.length));
    });
  };

  // ── 저장 ──
  /** 저장한 크기. 실패하면 null */
  const write = (from: Tab, list: Page[], path: string, options: SaveOptions = {}) =>
    work(t.error.save(baseName(path)), () => api.savePdf(list, { outline: O.forSave(from.doc.outline, list), ...options }, path));

  const saveTab = async (id: number, as = false): Promise<boolean> => {
    const x = tabOf(id);
    if (!x) return false;
    if (x.signed && !(await platform.confirm(t.dialog.signed))) return false;
    const path = (!as && x.path) || (await platform.pickSave(t.action.saveAs, join(x.folder, `${x.name || t.untitled}.pdf`)));
    if (!path || (await write(x, x.doc.pages, path)) === null) return false;
    patch(id, (y) => ({ path, opened: path, name: stem(path), folder: dirName(path), signed: false, doc: H.markSaved(y.doc, x.doc) }));
    void addRecent([path]);
    notify(path === x.path ? t.toast.saved : t.toast.savedAs(baseName(path)));
    return true;
  };

  /** 바뀐 게 있으면 저장할지 묻는다. false = 하던 일을 그만둔다 */
  const maybeSave = async (id: number): Promise<boolean> => {
    if (!tabOf(id)?.doc.dirty) return true;
    activate(id); // 무엇을 묻는지 보이게
    const r = await platform.confirmUnsaved(titleOf(tabOf(id)!));
    return r === "save" ? saveTab(id) : r === "discard";
  };

  const closeTab = async (id: number) => {
    if (!(await maybeSave(id))) return;
    const x = tabOf(id);
    if (!x) return;
    const next = neighbor(now.current.tabs, id);
    setTabs((list) => list.filter((y) => y.id !== id));
    if (now.current.active === id) {
      if (next !== null) activate(next);
      else {
        setActive(null);
        setTool(null);
        setSheet(null);
      }
    }
    forget(x.srcs);
    void api.closeSources([...x.srcs]);
  };

  const closeAll = async () => {
    for (const { id } of now.current.tabs) if (!(await maybeSave(id))) return false;
    return true;
  };

  /** 이름을 물어 사본으로 저장. 열린 문서는 그대로 둔다 */
  const saveCopy = async (caption: string, suffix: string, list: Page[], options: SaveOptions) => {
    const path = await platform.pickSave(caption, join(tab!.folder, `${tab!.name}${suffix}.pdf`));
    if (!path) return null;
    setSheet(null);
    const size = await write(tab!, list, path, options);
    return size === null ? null : { name: baseName(path), size };
  };

  const extract = async (rows: number[], shrink: Shrink) => {
    const r = await saveCopy(t.extract.title, t.dialog.extractSuffix, rows.map((i) => pages[i]), { shrink, part: true });
    if (r) notify(t.toast.extracted(rows.length, r.name));
  };

  const saveSmall = async (shrink: Shrink) => {
    const r = await saveCopy(t.shrink.title, t.dialog.smallSuffix, pages, { shrink });
    if (r) notify(t.toast.savedSize(r.name, sizeText(r.size)));
  };

  const savePassword = async (pw: string) => {
    if (await saveCopy(t.password.saveTitle, t.dialog.passwordSuffix, pages, { lock: { set: pw } })) notify(t.password.saved);
  };

  const saveUnlocked = async () => {
    if (!(await platform.confirm(t.dialog.unlock))) return;
    const r = await saveCopy(t.action.saveUnlocked, t.dialog.unlockedSuffix, pages, { lock: "none" });
    if (r) notify(t.toast.savedAs(r.name));
  };

  const saveWord = async () => {
    const path = await platform.pickSave(t.action.saveWord, join(tab!.folder, `${tab!.name}.docx`), "docx");
    if (!path) return;
    const done = await work(t.error.save(baseName(path)), async () => (await api.saveDocx(pages, path), true), t.toast.converting);
    if (done) notify(t.toast.savedAs(baseName(path)));
  };

  /** 덧붙인 것 · 채운 값이 있는 쪽은 그려 넣은 임시 문서의 쪽으로 바꾼다 (인쇄 · 이미지용). 다 쓰면 done() */
  const flatten = async (list: Page[]): Promise<{ pages: Page[]; done: () => void }> => {
    const marked = list.filter(isMarked);
    if (!marked.length) return { pages: list, done: () => {} };
    const o = await api.compose(marked);
    const flat = new Map(marked.map((p, index) => [p.id, { id: p.id, src: o.src, index, rot: 0 as const, w: o.sizes[index][0], h: o.sizes[index][1] }]));
    return { pages: list.map((p) => flat.get(p.id) ?? p), done: () => void api.closeSources([o.src]) };
  };

  const exportImages = async (rows: number[], options: ImageOptions) => {
    const folder = await platform.pickFolder(t.dialog.imageFolder(rows.length), tab!.folder);
    if (!folder) return;
    const names = rows.map((r) => join(folder, `${tab!.name}_${r + 1}.${options.quality === null ? "png" : "jpg"}`));
    const exists = (await api.pathsExist(names)).filter(Boolean).length;
    if (exists && !(await platform.confirm(t.dialog.imageOverwrite(exists)))) return;
    setSheet(null);
    const ok = await work(t.error.save(folder), async () => {
      const flat = await flatten(rows.map((r) => pages[r]));
      try {
        for (const [i, p] of flat.pages.entries()) await api.exportImage(p, options, names[i]);
      } finally {
        flat.done();
      }
      return true;
    });
    if (ok) notify(t.toast.images(rows.length));
  };

  const print = async () => {
    const rows = selected.size ? targets() : pages.map((_, i) => i);
    notify(t.toast.printing(rows.length));
    const flat = await work(t.error.kinds.pdf, () => flatten(rows.map((r) => pages[r])));
    if (flat) setPrinting(flat);
  };

  const runSplit = async (plan: SplitPlan) => {
    const paths = plan.names.map((n) => join(plan.folder, n));
    const exists = (await api.pathsExist(paths)).filter(Boolean).length;
    if (exists && !(await platform.confirm(t.split.overwrite(exists)))) return;
    setSheet(null);
    for (const [i, g] of plan.groups.entries()) {
      if ((await write(tab!, g.map((r) => pages[r]), paths[i], { shrink: plan.shrink, part: true })) === null) return;
    }
    notify(t.split.done(paths.length));
  };

  // ── 편집 도구 ──
  const pickedItem = picked?.item ? pages.find((p) => p.id === picked.page)?.items?.find((i) => i.id === picked.item) : undefined;
  const pickedImage = tool === "edit" && picked?.image !== undefined ? picked.image : undefined;

  const chooseTool = (next: Tool | null) => {
    setTool(next);
    setPicked(null);
    if (next && organizing) patch(active, { organizing: false });
    if (next === "sign" && !signature) setSheet("sign");
  };

  const editPage = async (page: Page, edit: Edit) => {
    if (editing.current || !tab) return;
    editing.current = true;
    const o = await work(t.error.kinds.pdf, () => api.editPage(page, edit.type === "dropAnnot" ? { ...edit, annot: annotNow(page, edit.annot) } : edit));
    editing.current = false;
    if (!o) return;
    // ponytail: 되돌리기로 안 쓰게 된 원본도 탭을 닫을 때까지 둔다. 한 쪽짜리라 작다.
    tab.srcs.add(o.src);
    const swap = (p: Page): Page =>
      p.src !== page.src || p.index !== page.index // 그새 되돌렸으면 그만둔다
        ? p
        : { ...p, src: o.src, index: 0, from: originOf(p), drop: edit.type === "dropAnnot" ? [...(p.drop ?? []), edit.annot] : p.drop };
    patch(tab.id, (x) => ({ doc: H.commit(x.doc, H.update(x.doc.pages, page.id, swap)), find: noHits(x.find) }));
    setPicked(null);
    notify(t.mark.edited);
  };

  const followLink = async (page: Page, l: LinkInfo) => {
    if (l.page !== null) {
      const { src } = originOf(page);
      const row = pages.findIndex((p) => originOf(p).src === src && originOf(p).index === l.page);
      return row < 0 ? notify(t.link.gone) : goto(row);
    }
    if (!l.url) return notify(t.link.blocked);
    const shown = l.url.length > 300 ? `${l.url.slice(0, 300)}…` : l.url;
    if (await platform.confirm(t.link.ask(shown))) await work(t.link.failed, async () => (await api.openUrl(page, l.annot), true));
  };

  const placeSign = (page: Page, u: number, v: number) => {
    if (!signature) return setSheet("sign");
    const w = Math.min(config.signWidth, (config.signWidth * signature.w) / signature.h);
    const h = (w * signature.h) / signature.w;
    const [vw, vh] = displaySize(page);
    const item: Item = { id: newItemId(), type: "image", png: signature.png, turn: page.rot, rect: boxAt(page, page.rot, u - w / 2 / vw, v - h / 2 / vh, w, h) };
    change(page.id, (p) => putItem(p, item));
    setTool("select");
    setPicked({ page: page.id, item: item.id });
  };

  const fieldName = () => {
    const taken = new Set(pages.flatMap((p) => p.items?.map((i) => (i.type === "field" ? i.name : "")) ?? []));
    let n = 1;
    while (taken.has(t.mark.defaultName(n))) n++;
    return t.mark.defaultName(n);
  };

  const removePicked = () => {
    if (!picked) return;
    const page = pages.find((p) => p.id === picked.page);
    if (picked.item) change(picked.page, (p) => dropItem(p, picked.item!));
    else if (page && pickedImage !== undefined) void editPage(page, { type: "removeImage", object: pickedImage });
    setPicked(null);
  };

  const replaceImage = async () => {
    const page = pages.find((p) => p.id === picked?.page);
    if (!page || pickedImage === undefined) return;
    const path = await platform.pickImage(t.mark.replaceImage, tab!.folder || undefined);
    if (path) await editPage(page, { type: "replaceImage", object: pickedImage, path });
  };

  const acts = useRef({ change, editPage, followLink, placeSign, fieldName });
  acts.current = { change, editPage, followLink, placeSign, fieldName };
  // 스크롤할 때마다 층을 다시 그리지 않게, 도구나 고른 것이 바뀔 때만 새로 만든다
  const marks = useMemo<MarkContext>(
    () => ({
      tool,
      style,
      picked,
      pick: setPicked,
      change: (id, fn) => acts.current.change(id, fn),
      edit: (p, e) => void acts.current.editPage(p, e),
      link: (p, l) => void acts.current.followLink(p, l),
      sign: (p, u, v) => acts.current.placeSign(p, u, v),
      fieldName: () => acts.current.fieldName(),
    }),
    [tool, style, picked],
  );

  const highlight = (rects: Map<string, Rect[]>) =>
    setDoc((d) =>
      H.commit(
        d,
        d.pages.map((p) => (rects.has(p.id) ? putItem(p, { id: newItemId(), type: "highlight", rects: rects.get(p.id)!, color: style.highlight }) : p)),
      ),
    );

  // ── 찾기 ──
  const search = async (query: string) => {
    const q = query.trim();
    if (!q || q === find.query) return find;
    const hits = await api.findText(pages, q);
    const index = hits.length ? Math.max(0, hits.findIndex((h) => h.row >= current)) : -1;
    const next = { open: true, query: q, hits, index: index - 1 };
    setFind(() => next);
    return next;
  };

  const step = (d: 1 | -1, state = find) => {
    if (!state.hits.length) return;
    const index = (state.index + d + state.hits.length) % state.hits.length;
    setFind(() => ({ ...state, index }));
    viewer.current?.showHit(state.hits[index]);
  };

  // ── 명령 ──
  const goto = (row: number) => {
    setCurrent(Math.max(0, Math.min(row, pages.length - 1)));
    if (viewer.current) viewer.current.goto(row);
    else aim(row);
  };
  const stepTab = (d: 1 | -1) => activate(tabs[(tabs.findIndex((x) => x.id === active) + d + tabs.length) % tabs.length].id);

  const commands: Record<Command, (() => void) | null> = {
    open: async () => openPaths(await platform.pickFiles(t.dialog.openTitle, tab?.folder || undefined)),
    add: hasDoc ? async () => addPaths(await platform.pickFiles(t.dialog.addTitle, tab.folder || undefined)) : null,
    save: hasDoc ? () => void saveTab(tab.id) : null,
    saveAs: hasDoc ? () => void saveTab(tab.id, true) : null,
    extract: hasDoc ? () => setSheet("extract") : null,
    split: hasDoc ? () => setSheet("split") : null,
    print: hasDoc ? () => void print() : null,
    undo: doc.past.length ? () => (setDoc(H.undo), setSelected(new Set()), setPicked(null)) : null,
    redo: doc.future.length ? () => (setDoc(H.redo), setSelected(new Set()), setPicked(null)) : null,
    selectAll: hasDoc ? () => setSelected(new Set(pages.map((p) => p.id))) : null,
    delete: hasDoc
      ? () => {
          if (pickedItem || pickedImage !== undefined) return removePicked(); // 고른 메모 · 서명이 있으면 쪽이 아니라 그것
          const rows = targets();
          if (rows.length >= pages.length) return notify(t.toast.cannotDeleteAll);
          const next = H.remove(pages, rows);
          apply(next, { goto: Math.min(rows[0], next.length - 1) });
          notify(t.toast.deleted(rows.length));
        }
      : null,
    rotateLeft: hasDoc ? () => apply(H.rotate(pages, targets(), 270), { select: [...selected] }) : null,
    rotateRight: hasDoc ? () => apply(H.rotate(pages, targets(), 90), { select: [...selected] }) : null,
    moveFront: hasDoc ? () => moveTo("front") : null,
    moveUp: hasDoc ? () => moveTo("up") : null,
    moveDown: hasDoc ? () => moveTo("down") : null,
    moveBack: hasDoc ? () => moveTo("back") : null,
    find: hasDoc ? () => setFind((f) => ({ ...f, open: true })) : null,
    findNext: hasDoc ? () => (find.open ? step(1) : setFind((f) => ({ ...f, open: true }))) : null,
    findPrev: hasDoc ? () => (find.open ? step(-1) : setFind((f) => ({ ...f, open: true }))) : null,
    organize: hasDoc ? () => (setTool(null), setPicked(null), patch(active, { organizing: !organizing })) : null,
    zoomIn: hasDoc ? () => setZoom(viewer.current?.scaled(config.zoomStep) ?? effectiveZoom) : null,
    zoomOut: hasDoc ? () => setZoom(viewer.current?.scaled(1 / config.zoomStep) ?? effectiveZoom) : null,
    actualSize: hasDoc ? () => setZoom(1) : null,
    fitWidth: hasDoc ? () => setZoom("width") : null,
    fitPage: hasDoc ? () => setZoom("page") : null,
    zoomAuto: hasDoc ? () => setZoom("auto") : null,
    firstPage: hasDoc && !organizing ? () => goto(0) : null,
    lastPage: hasDoc && !organizing ? () => goto(pages.length - 1) : null,
    tools: hasDoc ? () => chooseTool(tool ? null : "select") : null,
    closeTab: hasDoc ? () => void closeTab(tab.id) : null,
    nextTab: tabs.length > 1 ? () => stepTab(1) : null,
    prevTab: tabs.length > 1 ? () => stepTab(-1) : null,
  };

  function moveTo(where: H.MoveTo) {
    const rows = targets();
    const r = H.move(pages, rows, where);
    apply(r.pages, { select: r.pages.slice(r.at, r.at + rows.length).map((p) => p.id), goto: r.at });
  }

  const run = (cmd: Command | "menu", anchor?: HTMLElement) => {
    if (cmd === "menu") {
      const r = anchor!.getBoundingClientRect();
      setMenu({ x: r.left, y: r.bottom + 4, entries: mainMenu() });
      return;
    }
    commands[cmd]?.();
  };

  const item = (cmd: Command, label: string, icon?: LucideIcon): MenuItem => ({
    label,
    icon,
    hint: key(cmd),
    disabled: !commands[cmd],
    onSelect: () => commands[cmd]?.(),
  });

  const mainMenu = (): MenuEntry[] => {
    const a = t.action;
    return [
      { heading: t.menu.file },
      item("open", a.open, FolderOpen),
      item("add", a.add, FilePlus2),
      item("save", a.save, Save),
      item("saveAs", a.saveAs),
      { label: a.saveSmall, icon: ShrinkIcon, disabled: !hasDoc, onSelect: () => setSheet("shrink") },
      { label: a.savePassword, icon: Lock, disabled: !hasDoc, onSelect: () => setSheet("password") },
      ...(tab?.locked ? [{ label: a.saveUnlocked, icon: LockOpen, onSelect: () => void saveUnlocked() }] : []),
      "-",
      item("extract", a.extract, FileOutput),
      { label: a.exportImage, icon: ImageDown, disabled: !hasDoc, onSelect: () => setSheet("image") },
      ...(office.word ? [{ label: a.saveWord, icon: FileType, disabled: !hasDoc, onSelect: () => void saveWord() }] : []),
      item("split", a.split, Scissors),
      item("print", a.print, Printer),
      item("closeTab", a.closeTab, X),
      ...(recent.length
        ? (["-", { heading: t.menu.recent }, ...recent.slice(0, 5).map((p) => ({ label: baseName(p), onSelect: () => void openPaths([p]) }))] as MenuEntry[])
        : []),
      "-",
      { heading: t.menu.edit },
      item("undo", a.undo, Undo2),
      item("redo", a.redo, Redo2),
      item("selectAll", a.selectAll),
      item("find", a.find, Search),
      item("tools", a.tools, Highlighter),
      "-",
      { heading: t.menu.view },
      item("organize", a.organize, LayoutGrid),
      item("zoomAuto", a.zoomAuto),
      item("fitWidth", a.fitWidth),
      item("fitPage", a.fitPage),
      item("actualSize", a.actualSize),
      "-",
      { label: a.defaultApp, icon: FileCheck, onSelect: () => void setDefaultApp() },
      { label: a.about, icon: Info, onSelect: () => setSheet("about") },
      { label: a.quit, icon: LogOut, onSelect: () => platform.close() },
    ];
  };

  const pageMenu = (): MenuEntry[] => {
    const a = t.action;
    return [
      item("rotateLeft", a.rotateLeft, RotateCcw),
      item("rotateRight", a.rotateRight, RotateCw),
      "-",
      item("moveFront", a.moveFront, ArrowUpToLine),
      item("moveUp", a.moveUp, ArrowLeftToLine),
      item("moveDown", a.moveDown, ArrowRightToLine),
      item("moveBack", a.moveBack, ArrowDownToLine),
      "-",
      item("extract", a.extract, FileOutput),
      { label: a.exportImage, icon: ImageDown, onSelect: () => setSheet("image") },
      "-",
      { ...item("delete", a.delete, Trash2), danger: true },
    ];
  };

  // ── 썸네일 조작 ──
  const onThumb = (row: number, e: MouseEvent) => {
    const id = pages[row].id;
    if (e.shiftKey && anchorRow.current !== null) {
      const [a, b] = [anchorRow.current, row].sort((x, y) => x - y);
      setSelected(new Set(pages.slice(a, b + 1).map((p) => p.id)));
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected);
      if (!next.delete(id)) next.add(id);
      setSelected(next);
      anchorRow.current = row;
    } else {
      setSelected(new Set([id]));
      anchorRow.current = row;
    }
    if (!organizing) goto(row);
    else (setCurrent(row), aim(row));
  };

  const onThumbMenu = (row: number, e: MouseEvent) => {
    if (!selected.has(pages[row].id)) {
      setSelected(new Set([pages[row].id]));
      anchorRow.current = row;
    }
    setMenu({ x: e.clientX, y: e.clientY, entries: pageMenu() });
  };

  const onOpenThumb = (row: number) => {
    aim(row);
    patch(active, { organizing: false, current: row });
  };

  // ── 바깥에서 끌어 놓기 · 키보드 · 창 닫기: 최신 처리기를 ref 로 붙잡아 한 번만 등록 ──
  /** 쓰던 칸의 글을 적용한 뒤에 이어 간다 (칸 안에서 Ctrl+S 를 눌러도 빠지지 않게) */
  const settle = () => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && el.matches(".marks input, .marks textarea, .toolbar input")) flushSync(() => el.blur());
  };
  const escape = () => {
    if (picked) setPicked(null);
    else if (tool && tool !== "select") chooseTool("select");
    else setSelected(new Set());
  };
  const latest = useRef({ openDefaultApps, openPaths, addPaths, closeAll, run, hasDoc, escape, overlay: false });
  latest.current = { openDefaultApps, openPaths, addPaths, closeAll, run, hasDoc, escape, overlay: !!(prompt || menu || sheet) };

  useEffect(() => {
    platform.onFileDrop((e) => {
      const l = latest.current;
      if (e.type === "leave") return setDrop(null);
      const under = document.elementFromPoint(e.x, e.y);
      const thumb = under?.closest<HTMLElement>("[data-row]");
      const joining = l.hasDoc && !!under?.closest(".sidebar, .organize"); // 쪽 목록 위면 지금 문서에 끼우고, 그 밖에는 새 탭
      const row = thumb ? Number(thumb.dataset.row) : null;
      if (e.type === "over") {
        setDrop({ row, text: !l.hasDoc ? null : row !== null ? t.drop.insert(row + 1) : joining ? t.drop.add : t.drop.tab });
      } else {
        setDrop(null);
        void (joining ? l.addPaths(e.paths, row ?? undefined) : l.openPaths(e.paths));
      }
    });
    platform.onCloseRequested(() => {
      settle();
      return latest.current.closeAll();
    });
    platform.onOpenFiles((paths) => void latest.current.openPaths(paths));
    const keydown = (e: KeyboardEvent) => {
      const l = latest.current;
      if (l.overlay) return;
      if (e.key === "Escape") return l.escape();
      const cmd = commandFor(e);
      if (!cmd) return;
      e.preventDefault();
      settle();
      latest.current.run(cmd);
    };
    // 브라우저 기본 메뉴는 막고, 페이지 글자를 고른 채 오른쪽 클릭하면 '복사' 만 띄운다
    const noMenu = (e: globalThis.MouseEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      const text = window.getSelection()?.toString() ?? "";
      if (text && (e.target as HTMLElement).closest?.(".text-layer")) {
        setMenu({
          x: e.clientX,
          y: e.clientY,
          entries: [{ label: t.action.copy, icon: Copy, hint: "Ctrl+C", onSelect: () => void navigator.clipboard.writeText(text) }],
        });
      }
    };
    // Ctrl+C 도 메뉴의 '복사' 와 똑같은 글을 넣는다 (브라우저의 복사용 글 만들기는 떠 있는 상자에서 결과가 다를 수 있다)
    const copy = (e: ClipboardEvent) => {
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      const el = node instanceof Element ? node : node?.parentElement;
      if (!sel?.toString() || !el?.closest(".text-layer")) return;
      e.preventDefault();
      e.clipboardData?.setData("text/plain", sel.toString());
    };
    window.addEventListener("keydown", keydown);
    window.addEventListener("contextmenu", noMenu);
    window.addEventListener("copy", copy);
    void platform.getRecent().then(setRecent);
    void api
      .officeApps()
      .then((apps) => (setOffice(apps), setOfficeApps(apps)), () => {})
      .then(() => api.launchFiles())
      .then((files) => (files.length ? latest.current.openPaths(files) : undefined))
      // 파일을 다 연 뒤에 묻는다
      .then(async () => {
        if ((await api.defaultApp()) === false && (await platform.offerDefaultApp())) await latest.current.openDefaultApps();
      })
      .catch(() => {}); // 못 물어봐도 쓰는 데 지장이 없다
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("contextmenu", noMenu);
      window.removeEventListener("copy", copy);
    };
  }, []);

  useEffect(() => {
    platform.setTitle(hasDoc ? `${doc.dirty ? "*" : ""}${title} - ${t.appName}` : t.appName);
  }, [title, doc.dirty, hasDoc]);

  const closeSheet = useCallback(() => setSheet(null), []);
  const donePrinting = useCallback(() => setPrinting((p) => (p?.done(), null)), []);
  const findStatus = !find.query ? "" : find.hits.length ? t.find.count(find.index + 1, find.hits.length) : t.find.none;
  const thumbProps = {
    pages,
    selected,
    current,
    dropRow: drop?.row ?? null,
    onPointer: onThumb,
    onOpen: onOpenThumb,
    onMenu: onThumbMenu,
    onReorder: (ids: string[], overId: string) => apply(H.reorder(pages, ids, overId), { select: ids }),
  };

  const sheets: Record<SheetName, () => ReactNode> = {
    extract: () => <ExtractSheet rows={targets()} total={pages.length} onRun={(r, s) => void extract(r, s)} onClose={closeSheet} />,
    image: () => <ImageSheet pages={pages} rows={selected.size ? targets() : pages.map((_, i) => i)} onRun={(r, o) => void exportImages(r, o)} onClose={closeSheet} />,
    split: () => <SplitSheet total={pages.length} folder={tab!.folder} prefix={tab!.name} onRun={(p) => void runSplit(p)} onClose={closeSheet} />,
    shrink: () => <ShrinkSheet onRun={(s) => void saveSmall(s)} onClose={closeSheet} />,
    password: () => <PasswordSaveSheet onSave={(pw) => void savePassword(pw)} onClose={closeSheet} />,
    sign: () => <SignSheet folder={tab!.folder} onUse={(p) => (setSignature(p), setTool("sign"), closeSheet())} onClose={closeSheet} />,
    about: () => <AboutSheet onClose={closeSheet} />,
  };

  return (
    <div className={`app${tabs.length > 1 ? " with-tabs" : ""}`}>
      {tabs.length > 1 && (
        <TabBar
          tabs={tabs.map((x) => ({ id: x.id, title: titleOf(x), path: x.path, dirty: x.doc.dirty }))}
          active={active}
          onPick={activate}
          onClose={(id) => void closeTab(id)}
        />
      )}
      <CommandBar
        title={title}
        dirty={doc.dirty && hasDoc}
        hasDoc={hasDoc}
        canUndo={doc.past.length > 0}
        canRedo={doc.future.length > 0}
        organizing={organizing}
        tools={tool !== null}
        showTitle={tabs.length < 2}
        run={run}
      />
      <div className="workspace">
        {hasDoc && !organizing && (
          <aside className="sidebar" aria-label={side === "pages" ? t.sidebar.title : t.sidebar.outline}>
            <header className="sidebar-head">
              <div className="sidebar-tabs" role="tablist">
                {(["pages", "outline"] as const).map((s) => (
                  <button key={s} type="button" role="tab" aria-selected={side === s} className="sidebar-tab" onClick={() => setSide(s)}>
                    {s === "pages" ? t.sidebar.title : t.sidebar.outline}
                  </button>
                ))}
              </div>
              {side === "outline" ? (
                <button type="button" className="sidebar-add" onClick={() => outlineBox.current?.add()} title={t.outline.add} aria-label={t.outline.add}>
                  <BookmarkPlus className="icon" strokeWidth={1.75} aria-hidden />
                </button>
              ) : selected.size ? (
                <button type="button" className="chip" onClick={() => setSelected(new Set())} title={t.action.clearSelection}>
                  {t.sidebar.selected(selected.size)}
                  <X className="icon" strokeWidth={2} aria-hidden />
                </button>
              ) : (
                <span className="sidebar-count">{t.sidebar.count(pages.length)}</span>
              )}
            </header>
            {side === "pages" ? (
              <Thumbnails {...thumbProps} box={config.thumbSize} layout="list" />
            ) : (
              <Outline
                ref={outlineBox}
                outline={doc.outline}
                pages={pages}
                current={current}
                onChange={(next) => setDoc((d) => H.commit(d, d.pages, next))}
                onGoto={goto}
                onMenu={(x, y, entries) => setMenu({ x, y, entries })}
              />
            )}
          </aside>
        )}
        <main className="canvas">
          {tool && hasDoc && !organizing && (
            <ToolBar
              tool={tool}
              style={style}
              item={pickedItem}
              image={pickedImage !== undefined}
              onTool={chooseTool}
              onStyle={(s) => setStyle((old) => ({ ...old, ...s }))}
              onItem={(i, more) => picked && change(picked.page, (p) => putItem(p, i.type === "text" ? fitText(p, i) : i), more)}
              onRemove={removePicked}
              onReplaceImage={() => void replaceImage()}
              onChangeSign={() => setSheet("sign")}
              onClose={() => chooseTool(null)}
            />
          )}
          <div className="stage">
          {!hasDoc ? (
            <EmptyState
              recent={recent}
              hot={!!drop}
              onPick={() => run("open")}
              onRecent={(p) => void openPaths([p])}
            />
          ) : organizing ? (
            <div className="organize">
              <Thumbnails {...thumbProps} box={config.gridThumbSize} layout="grid" />
            </div>
          ) : (
            <Viewer
              key={tab.id}
              ref={viewer}
              place={tab.place}
              marks={marks}
              onHighlight={highlight}
              pages={pages}
              zoom={tab.zoom}
              hits={find.open ? find.hits : []}
              hitIndex={find.index}
              onZoom={setZoom}
              onEffectiveZoom={setEffectiveZoom}
              onCurrent={setCurrent}
            />
          )}
          {find.open && hasDoc && (
            <FindBar
              key={tab.id}
              initial={find.query}
              status={findStatus}
              onSearch={(q) => void search(q).then((s) => s !== find && step(1, s))}
              onStep={(d) => step(d)}
              onClose={() => setFind(() => noFind)}
            />
          )}
          {hasDoc && !organizing && (
            <ZoomBar
              current={current}
              total={pages.length}
              zoom={effectiveZoom}
              onGoto={goto}
              onZoom={setZoom}
              zoomIn={() => run("zoomIn")}
              zoomOut={() => run("zoomOut")}
            />
          )}
          <Toast text={drop?.text ?? toast} />
          {sheet && (hasDoc || sheet === "about") && <Fragment key={`${sheet}${active}`}>{sheets[sheet]()}</Fragment>}
          </div>
        </main>
      </div>
      {prompt && <PasswordPrompt name={prompt.name} wrong={prompt.wrong} onDone={prompt.resolve} />}
      {menu && <Menu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
      {printing && <PrintView pages={printing.pages} onDone={donePrinting} />}
    </div>
  );
}

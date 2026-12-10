import {
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  BookmarkPlus,
  Copy,
  FileOutput,
  FilePlus2,
  FolderOpen,
  ImageDown,
  Info,
  LayoutGrid,
  Lock,
  LogOut,
  Printer,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  Search,
  Trash2,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { CommandBar } from "./components/CommandBar";
import { FindBar, Toast, ZoomBar } from "./components/Overlays";
import { Outline, type OutlineHandle } from "./components/Outline";
import { AboutSheet, EmptyState, PasswordPrompt, PasswordSaveSheet, SplitSheet, type SplitPlan } from "./components/Panels";
import { PrintView } from "./components/PrintView";
import { forgetText } from "./components/TextLayer";
import { Thumbnails } from "./components/Thumbnails";
import { Menu, type MenuEntry, type MenuItem } from "./components/ui";
import { Viewer, type ViewerHandle, type ZoomMode } from "./components/Viewer";
import { config, isOpenable, isPdf } from "./config";
import { t } from "./i18n/ko";
import { api, type Hit, isEngineError, type Page } from "./lib/api";
import { platform } from "./lib/platform";
import { type Command, commandFor, shortcuts } from "./shortcuts";
import * as H from "./state/history";
import * as O from "./state/outline";

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const stem = (p: string) => baseName(p).replace(/\.[^.]+$/, "");
const dirName = (p: string) => p.slice(0, Math.max(0, p.length - baseName(p).length - 1));
const join = (dir: string, name: string) => (dir ? `${dir}\\${name}` : name);
const key = (cmd: Command) => shortcuts[cmd][0].replace("Arrow", "");

function errorText(e: unknown) {
  if (isEngineError(e)) return t.error.kinds[e.kind] ?? e.detail ?? e.kind;
  return String(e);
}

interface FindState {
  open: boolean;
  query: string;
  hits: Hit[];
  index: number;
}
const noFind: FindState = { open: false, query: "", hits: [], index: -1 };

export default function App() {
  const [doc, setDoc] = useState<H.Doc>(H.emptyDoc);
  const [file, setFile] = useState({ path: null as string | null, name: "", folder: "" });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [current, setCurrent] = useState(0);
  const [zoom, setZoom] = useState<ZoomMode>("auto");
  const [effectiveZoom, setEffectiveZoom] = useState(1);
  const [organizing, setOrganizing] = useState(false);
  const [find, setFind] = useState<FindState>(noFind);
  const [sheet, setSheet] = useState<"split" | "password" | "about" | null>(null);
  const [side, setSide] = useState<"pages" | "outline">("pages");
  const [prompt, setPrompt] = useState<{ name: string; wrong: boolean; resolve: (pw: string | null) => void } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ row: number | null; text: string | null } | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const [printing, setPrinting] = useState<Page[] | null>(null);

  const viewer = useRef<ViewerHandle>(null);
  const outlineBox = useRef<OutlineHandle>(null);
  const sources = useRef(new Set<number>());
  const anchorRow = useRef<number | null>(null);
  const toastTimer = useRef(0);
  const pending = useRef<number | null>(null); // 화면이 다시 그려진 뒤 이동할 페이지

  const pages = doc.pages;
  const hasDoc = pages.length > 0;
  const title = hasDoc ? (file.path ? baseName(file.path) : `${file.name || t.untitled}.pdf`) : t.appName;

  // ── 알림 ──
  const notify = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), config.toastMs);
  }, []);

  // ── 편집 적용 ──
  const apply = (next: Page[], opts: { select?: string[]; goto?: number; outline?: O.Mark[] } = {}) => {
    setDoc((d) => H.commit(d, next, opts.outline));
    setSelected(new Set(opts.select ?? []));
    setFind((f) => ({ ...f, hits: [], index: -1, query: "" }));
    if (opts.goto !== undefined) pending.current = opts.goto;
  };

  useEffect(() => {
    if (pending.current === null) return;
    const row = pending.current;
    pending.current = null;
    requestAnimationFrame(() => viewer.current?.goto(row));
  }, [doc.pages]);

  /** 선택한 페이지, 없으면 지금 보고 있는 페이지 (행 번호, 문서 순서) */
  const targets = (): number[] => {
    const rows = pages.flatMap((p, i) => (selected.has(p.id) ? [i] : []));
    return rows.length ? rows : hasDoc ? [Math.min(current, pages.length - 1)] : [];
  };

  // ── 파일 ──
  const askPassword = (name: string, wrong: boolean) =>
    new Promise<string | null>((resolve) => setPrompt({ name, wrong, resolve }));

  const loadFile = async (path: string): Promise<{ pages: Page[]; outline: O.Mark[] } | null> => {
    let password: string | undefined;
    for (;;) {
      try {
        const o = await api.openFile(path, password);
        sources.current.add(o.src);
        // 목차를 못 읽어도 문서는 연다
        const outline = await api.outline(o.src).then((b) => O.fromFile(o.src, b), () => []);
        const pages = o.sizes.map(([w, h], index) => ({ id: `${o.src}:${index}`, src: o.src, index, rot: 0 as const, w, h }));
        return { pages, outline };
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
      }
    }
  };

  const addRecent = async (paths: string[]) => {
    const keyOf = (p: string) => p.toLowerCase();
    const now = await platform.getRecent();
    const next = [...paths, ...now.filter((p) => !paths.some((q) => keyOf(q) === keyOf(p)))].slice(0, config.recentMax);
    await platform.setRecent(next);
    setRecent(next);
  };

  const write = async (list: Page[], path: string, password?: string) => {
    try {
      await api.savePdf(list, O.forSave(doc.outline, list), path, password);
      return true;
    } catch (e) {
      await platform.error(t.error.save(baseName(path)), errorText(e));
      return false;
    }
  };

  const saveAs = async (): Promise<boolean> => {
    if (!hasDoc) return false;
    const path = await platform.pickSave(t.action.saveAs, join(file.folder, `${file.name || t.untitled}.pdf`));
    if (!path || !(await write(pages, path))) return false;
    setFile({ path, name: stem(path), folder: dirName(path) });
    setDoc(H.markSaved);
    void addRecent([path]);
    notify(t.toast.savedAs(baseName(path)));
    return true;
  };

  const save = async (): Promise<boolean> => {
    if (!hasDoc) return false;
    if (!file.path) return saveAs();
    if (!(await write(pages, file.path))) return false;
    setDoc(H.markSaved);
    void addRecent([file.path]);
    notify(t.toast.saved);
    return true;
  };

  const maybeSave = async (): Promise<boolean> => {
    if (!doc.dirty || !hasDoc) return true;
    const r = await platform.confirmUnsaved();
    return r === "save" ? save() : r === "discard";
  };

  const openPaths = async (paths: string[], opts: { replace?: boolean; at?: number } = {}) => {
    paths = paths.filter(isOpenable);
    if (!paths.length) return;
    const replace = opts.replace || !hasDoc;
    if (replace && !(await maybeSave())) return;
    const loaded: { path: string; pages: Page[]; outline: O.Mark[] }[] = [];
    for (const path of paths) {
      const file = await loadFile(path);
      if (file) loaded.push({ path, ...file });
    }
    if (!loaded.length) return;
    const added = loaded.flatMap((l) => l.pages);
    const addedOutline = loaded.flatMap((l) => l.outline);
    void addRecent(loaded.map((l) => l.path).filter(isPdf));
    if (replace) {
      const keep = new Set(added.map((p) => p.src));
      const old = [...sources.current].filter((s) => !keep.has(s));
      old.forEach((s) => sources.current.delete(s));
      if (old.length) {
        void api.closeSources(old);
        forgetText(old);
      }
      const first = loaded[0].path;
      // 이미지로 시작했거나 여러 파일을 합쳤으면 저장할 때 이름을 묻는다
      setFile({ path: isPdf(first) && loaded.length === 1 ? first : null, name: stem(first), folder: dirName(first) });
      setDoc(H.load(added, addedOutline, loaded.length > 1 || !isPdf(first)));
      setSelected(new Set());
      setFind(noFind);
      setOrganizing(false);
      setZoom("auto");
      setCurrent(0);
      pending.current = 0;
    } else {
      const at = opts.at ?? pages.length;
      // 끼운 파일의 목차는 목차 맨 끝에 붙인다
      apply(H.insert(pages, at, added), { select: added.map((p) => p.id), goto: at, outline: [...doc.outline, ...addedOutline] });
      notify(t.toast.added(added.length));
    }
  };

  const extract = async () => {
    const rows = targets();
    const path = await platform.pickSave(t.tooltip.extract, join(file.folder, `${file.name}${t.dialog.extractSuffix}.pdf`));
    if (path && (await write(rows.map((r) => pages[r]), path))) notify(t.toast.extracted(rows.length, baseName(path)));
  };

  const exportPng = async () => {
    const rows = targets();
    const folder = await platform.pickFolder(t.dialog.pngFolder(rows.length), file.folder);
    if (!folder) return;
    const names = rows.map((r) => join(folder, `${file.name}_${r + 1}.png`));
    const exists = (await api.pathsExist(names)).filter(Boolean).length;
    if (exists && !(await platform.confirm(t.dialog.pngOverwrite(exists)))) return;
    try {
      for (const [i, r] of rows.entries()) await api.exportPng(pages[r], config.pngDpi, names[i]);
      notify(t.toast.png(rows.length));
    } catch (e) {
      await platform.error(t.error.save(folder), errorText(e));
    }
  };

  const runSplit = async (plan: SplitPlan) => {
    const paths = plan.names.map((n) => join(plan.folder, n));
    const exists = (await api.pathsExist(paths)).filter(Boolean).length;
    if (exists && !(await platform.confirm(t.split.overwrite(exists)))) return;
    setSheet(null);
    for (const [i, g] of plan.groups.entries()) {
      if (!(await write(g.map((r) => pages[r]), paths[i]))) return;
    }
    notify(t.split.done(paths.length));
  };

  const savePassword = async (pw: string) => {
    const path = await platform.pickSave(t.password.saveTitle, join(file.folder, `${file.name}${t.dialog.passwordSuffix}.pdf`));
    if (!path) return;
    setSheet(null);
    if (await write(pages, path, pw)) notify(t.password.saved);
  };

  // ── 찾기 ──
  const search = async (query: string) => {
    const q = query.trim();
    if (!q || q === find.query) return find;
    const hits = await api.findText(pages, q);
    const index = hits.length ? Math.max(0, hits.findIndex((h) => h.row >= current)) : -1;
    const next = { open: true, query: q, hits, index: index - 1 };
    setFind(next);
    return next;
  };

  const step = (d: 1 | -1, state = find) => {
    if (!state.hits.length) return;
    const index = (state.index + d + state.hits.length) % state.hits.length;
    setFind({ ...state, index });
    viewer.current?.showHit(state.hits[index]);
  };

  // ── 명령 ──
  const goto = (row: number) => {
    setCurrent(Math.max(0, Math.min(row, pages.length - 1)));
    viewer.current?.goto(row);
  };

  const commands: Record<Command, (() => void) | null> = {
    open: async () => openPaths(await platform.pickFiles(t.dialog.openTitle, file.folder || undefined), { replace: true }),
    add: hasDoc ? async () => openPaths(await platform.pickFiles(t.dialog.addTitle, file.folder || undefined)) : null,
    save: hasDoc ? () => void save() : null,
    saveAs: hasDoc ? () => void saveAs() : null,
    extract: hasDoc ? () => void extract() : null,
    split: hasDoc ? () => setSheet("split") : null,
    print: hasDoc
      ? () => {
          const rows = selected.size ? targets() : pages.map((_, i) => i);
          notify(t.toast.printing(rows.length));
          setPrinting(rows.map((r) => pages[r]));
        }
      : null,
    undo: doc.past.length ? () => (setDoc(H.undo), setSelected(new Set())) : null,
    redo: doc.future.length ? () => (setDoc(H.redo), setSelected(new Set())) : null,
    selectAll: hasDoc ? () => setSelected(new Set(pages.map((p) => p.id))) : null,
    delete: hasDoc
      ? () => {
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
    organize: hasDoc ? () => setOrganizing((o) => !o) : null,
    zoomIn: hasDoc ? () => setZoom(viewer.current?.scaled(config.zoomStep) ?? effectiveZoom) : null,
    zoomOut: hasDoc ? () => setZoom(viewer.current?.scaled(1 / config.zoomStep) ?? effectiveZoom) : null,
    actualSize: hasDoc ? () => setZoom(1) : null,
    fitWidth: hasDoc ? () => setZoom("width") : null,
    fitPage: hasDoc ? () => setZoom("page") : null,
    zoomAuto: hasDoc ? () => setZoom("auto") : null,
    firstPage: hasDoc && !organizing ? () => goto(0) : null,
    lastPage: hasDoc && !organizing ? () => goto(pages.length - 1) : null,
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
      { label: a.savePassword, icon: Lock, disabled: !hasDoc, onSelect: () => setSheet("password") },
      "-",
      item("extract", a.extract, FileOutput),
      { label: a.exportPng, icon: ImageDown, disabled: !hasDoc, onSelect: () => void exportPng() },
      item("split", a.split, Scissors),
      item("print", a.print, Printer),
      ...(recent.length
        ? (["-", { heading: t.menu.recent }, ...recent.slice(0, 5).map((p) => ({ label: baseName(p), onSelect: () => void openPaths([p], { replace: true }) }))] as MenuEntry[])
        : []),
      "-",
      { heading: t.menu.edit },
      item("undo", a.undo, Undo2),
      item("redo", a.redo, Redo2),
      item("selectAll", a.selectAll),
      item("find", a.find, Search),
      "-",
      { heading: t.menu.view },
      item("organize", a.organize, LayoutGrid),
      item("zoomAuto", a.zoomAuto),
      item("fitWidth", a.fitWidth),
      item("fitPage", a.fitPage),
      item("actualSize", a.actualSize),
      "-",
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
      { label: a.exportPng, icon: ImageDown, onSelect: () => void exportPng() },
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
    else setCurrent(row);
  };

  const onThumbMenu = (row: number, e: MouseEvent) => {
    if (!selected.has(pages[row].id)) {
      setSelected(new Set([pages[row].id]));
      anchorRow.current = row;
    }
    setMenu({ x: e.clientX, y: e.clientY, entries: pageMenu() });
  };

  const onOpenThumb = (row: number) => {
    setOrganizing(false);
    pending.current = row;
    setCurrent(row);
  };

  // ── 바깥에서 끌어 놓기 · 키보드 · 창 닫기: 최신 처리기를 ref 로 붙잡아 한 번만 등록 ──
  const latest = useRef({ openPaths, maybeSave, run, hasDoc, overlay: false, clearSelection: () => {} });
  latest.current = {
    openPaths,
    maybeSave,
    run,
    hasDoc,
    overlay: !!(prompt || menu || sheet),
    clearSelection: () => setSelected(new Set()),
  };

  useEffect(() => {
    platform.onFileDrop((e) => {
      const l = latest.current;
      if (e.type === "leave") return setDrop(null);
      const thumb = (document.elementFromPoint(e.x, e.y) as HTMLElement | null)?.closest<HTMLElement>("[data-row]");
      const row = thumb ? Number(thumb.dataset.row) : null;
      if (e.type === "over") {
        setDrop({ row, text: l.hasDoc ? (row !== null ? t.drop.insert(row + 1) : t.drop.add) : null });
      } else {
        setDrop(null);
        void l.openPaths(e.paths, { at: row ?? undefined });
      }
    });
    platform.onCloseRequested(() => latest.current.maybeSave());
    const keydown = (e: KeyboardEvent) => {
      const l = latest.current;
      if (l.overlay) return;
      if (e.key === "Escape") return l.clearSelection();
      const cmd = commandFor(e);
      if (!cmd) return;
      e.preventDefault();
      l.run(cmd);
    };
    // 브라우저 기본 메뉴는 막고, 페이지 글자를 고른 채 오른쪽 클릭하면 '복사' 만 띄운다
    const noMenu = (e: globalThis.MouseEvent) => {
      if (e.target instanceof HTMLInputElement) return;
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
    void api.launchFiles().then((files) => { if (files.length) void latest.current.openPaths(files, { replace: true }); });
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("contextmenu", noMenu);
      window.removeEventListener("copy", copy);
    };
  }, []);

  useEffect(() => {
    platform.setTitle(hasDoc ? `${doc.dirty ? "*" : ""}${title} - ${t.appName}` : t.appName);
  }, [title, doc.dirty, hasDoc]);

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

  return (
    <div className="app">
      <CommandBar
        title={title}
        dirty={doc.dirty && hasDoc}
        hasDoc={hasDoc}
        canUndo={doc.past.length > 0}
        canRedo={doc.future.length > 0}
        organizing={organizing}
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
          {!hasDoc ? (
            <EmptyState
              recent={recent}
              hot={!!drop}
              onPick={() => run("open")}
              onRecent={(p) => void openPaths([p], { replace: true })}
            />
          ) : organizing ? (
            <div className="organize">
              <Thumbnails {...thumbProps} box={config.gridThumbSize} layout="grid" />
            </div>
          ) : (
            <Viewer
              ref={viewer}
              pages={pages}
              zoom={zoom}
              hits={find.open ? find.hits : []}
              hitIndex={find.index}
              onZoom={setZoom}
              onEffectiveZoom={setEffectiveZoom}
              onCurrent={setCurrent}
            />
          )}
          {find.open && hasDoc && (
            <FindBar
              status={findStatus}
              onSearch={(q) => void search(q).then((s) => s !== find && step(1, s))}
              onStep={(d) => step(d)}
              onClose={() => setFind(noFind)}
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
          {sheet === "split" && (
            <SplitSheet total={pages.length} folder={file.folder} prefix={file.name} onRun={(p) => void runSplit(p)} onClose={() => setSheet(null)} />
          )}
          {sheet === "password" && <PasswordSaveSheet onSave={(pw) => void savePassword(pw)} onClose={() => setSheet(null)} />}
          {sheet === "about" && <AboutSheet onClose={() => setSheet(null)} />}
        </main>
      </div>
      {prompt && <PasswordPrompt name={prompt.name} wrong={prompt.wrong} onDone={prompt.resolve} />}
      {menu && <Menu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
      {printing && <PrintView pages={printing} onDone={() => setPrinting(null)} />}
    </div>
  );
}

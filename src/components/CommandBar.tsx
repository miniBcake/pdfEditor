import {
  FilePlus2,
  FileOutput,
  FolderOpen,
  Highlighter,
  LayoutGrid,
  Menu as MenuIcon,
  Printer,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  Search,
  Trash2,
  Undo2,
} from "lucide-react";
import { t } from "../i18n/ko";
import { type Command, withKey } from "../shortcuts";
import { Divider, IconButton } from "./ui";

export interface CommandBarProps {
  title: string;
  dirty: boolean;
  hasDoc: boolean;
  canUndo: boolean;
  canRedo: boolean;
  organizing: boolean;
  tools: boolean;
  /** 탭 줄에 이름이 나오면 여기서는 뺀다 */
  showTitle: boolean;
  run: (cmd: Command | "menu", anchor?: HTMLElement) => void;
}

export function CommandBar({ title, dirty, hasDoc, canUndo, canRedo, organizing, tools, showTitle, run }: CommandBarProps) {
  const a = t.action;
  return (
    <header className="commandbar">
      <button
        type="button"
        className="btn"
        aria-label={a.menu}
        title={a.menu}
        onClick={(e) => run("menu", e.currentTarget)}
      >
        <MenuIcon className="icon" strokeWidth={1.75} aria-hidden />
      </button>
      {showTitle && (
        <div className="doc-title" title={title}>
          <span className="doc-name">{title}</span>
          {dirty && <span className="dirty-dot" aria-label="저장 안 됨" />}
        </div>
      )}
      <Divider />
      <IconButton icon={FolderOpen} label={a.open} title={withKey(a.open, "open")} showLabel onClick={() => run("open")} />
      <IconButton icon={FilePlus2} label={a.add} title={withKey(a.add, "add")} showLabel onClick={() => run("add")} disabled={!hasDoc} />
      <Divider />
      <IconButton icon={Undo2} label={a.undo} title={withKey(a.undo, "undo")} onClick={() => run("undo")} disabled={!canUndo} />
      <IconButton icon={Redo2} label={a.redo} title={withKey(a.redo, "redo")} onClick={() => run("redo")} disabled={!canRedo} />
      <Divider />
      <IconButton icon={RotateCcw} label={a.rotateLeft} title={withKey(a.rotateLeft, "rotateLeft")} onClick={() => run("rotateLeft")} disabled={!hasDoc} />
      <IconButton icon={RotateCw} label={a.rotateRight} title={withKey(a.rotateRight, "rotateRight")} onClick={() => run("rotateRight")} disabled={!hasDoc} />
      <IconButton icon={Trash2} label={a.delete} title={withKey(a.delete, "delete")} onClick={() => run("delete")} disabled={!hasDoc} />
      <Divider />
      <IconButton icon={Highlighter} label={a.tools} title={withKey(t.tooltip.tools, "tools")} showLabel pressed={tools} onClick={() => run("tools")} disabled={!hasDoc} />
      <IconButton icon={FileOutput} label={a.extract} title={withKey(t.tooltip.extract, "extract")} showLabel onClick={() => run("extract")} disabled={!hasDoc} />
      <IconButton icon={Scissors} label={a.split} title={withKey(a.split, "split")} showLabel onClick={() => run("split")} disabled={!hasDoc} />
      <IconButton icon={LayoutGrid} label={a.organize} title={withKey(t.tooltip.organize, "organize")} showLabel pressed={organizing} onClick={() => run("organize")} disabled={!hasDoc} />
      <span className="spacer" />
      <IconButton icon={Search} label={a.find} title={withKey(a.find, "find")} onClick={() => run("find")} disabled={!hasDoc} />
      <IconButton icon={Printer} label={a.print} title={withKey(a.print, "print")} onClick={() => run("print")} disabled={!hasDoc} />
      <IconButton
        icon={Save}
        label={a.save}
        title={withKey(a.save, "save")}
        showLabel
        variant={dirty && hasDoc ? "primary" : undefined}
        onClick={() => run("save")}
        disabled={!hasDoc}
      />
    </header>
  );
}

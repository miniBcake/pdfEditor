/** 단축키 목록. 명령 이름 → 키 조합들. 화면의 툴팁도 여기서 읽는다. */
export const shortcuts = {
  open: ["Ctrl+O"],
  add: ["Ctrl+I"],
  save: ["Ctrl+S"],
  saveAs: ["Ctrl+Shift+S"],
  extract: ["Ctrl+E"],
  split: ["Ctrl+Shift+E"],
  print: ["Ctrl+P"],
  undo: ["Ctrl+Z"],
  redo: ["Ctrl+Y", "Ctrl+Shift+Z"],
  selectAll: ["Ctrl+A"],
  delete: ["Delete"],
  rotateLeft: ["Ctrl+L"],
  rotateRight: ["Ctrl+R"],
  moveFront: ["Alt+Home"],
  moveUp: ["Alt+ArrowLeft", "Alt+ArrowUp"],
  moveDown: ["Alt+ArrowRight", "Alt+ArrowDown"],
  moveBack: ["Alt+End"],
  find: ["Ctrl+F"],
  findNext: ["F3"],
  findPrev: ["Shift+F3"],
  organize: ["Ctrl+G"],
  zoomIn: ["Ctrl+=", "Ctrl++"],
  zoomOut: ["Ctrl+-"],
  actualSize: ["Ctrl+1"],
  fitWidth: ["Ctrl+2"],
  zoomAuto: ["Ctrl+3"],
  fitPage: ["Ctrl+0"],
  firstPage: ["Home"],
  lastPage: ["End"],
  tools: ["Ctrl+D"],
  closeTab: ["Ctrl+W", "Ctrl+F4"],
  nextTab: ["Ctrl+Tab", "Ctrl+PageDown"],
  prevTab: ["Ctrl+Shift+Tab", "Ctrl+PageUp"],
} as const;

export type Command = keyof typeof shortcuts;

function combo(e: KeyboardEvent): string {
  const parts = [];
  // 한글 입력 상태에서는 Ctrl+S 가 'ㄴ' 으로 오므로 글자 키는 자판 위치(KeyS)로 읽는다
  const key = /^Key[A-Z]$/.test(e.code ?? "") ? e.code.slice(3) : e.key;
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  // 기호 키는 Shift 를 빼고 비교한다 ('Ctrl+Shift+=' 대신 'Ctrl++'). 글자 · 숫자 · 기능 키는 Shift 를 살린다.
  if (e.shiftKey && (key.length > 1 || /[\p{L}\p{N}]/u.test(key))) parts.push("Shift");
  parts.push(key.length === 1 ? key.toUpperCase() : key);
  return parts.join("+");
}

/** 눌린 키에 해당하는 명령. 글자를 입력하는 칸에서는 Ctrl/Alt/F키 조합만 받는다. */
export function commandFor(e: KeyboardEvent): Command | undefined {
  const typing = ["INPUT", "TEXTAREA", "SELECT"].includes((e.target as HTMLElement | null)?.tagName ?? "");
  const pressed = combo(e);
  for (const [cmd, keys] of Object.entries(shortcuts) as [Command, readonly string[]][]) {
    if (keys.some((k) => k.toUpperCase() === pressed.toUpperCase())) {
      if (typing && !/^(Ctrl|Alt|F\d|Shift\+F\d)/.test(pressed)) return undefined;
      if (typing && ["selectAll", "undo", "redo"].includes(cmd)) return undefined; // 입력칸 안에서는 글자 편집
      return cmd;
    }
  }
  return undefined;
}

/** 툴팁용: '저장 (Ctrl+S)' */
export function withKey(label: string, cmd: Command) {
  return `${label} (${shortcuts[cmd][0].replace("Arrow", "")})`;
}

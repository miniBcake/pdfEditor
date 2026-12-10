/** 화면에 나오는 모든 문구. 다른 언어를 붙이려면 같은 모양의 파일을 하나 더 만들면 된다. */
export const ko = {
  appName: "PDF 편집기",
  untitled: "새 문서",

  action: {
    menu: "메뉴",
    open: "열기",
    add: "파일 추가",
    save: "저장",
    saveAs: "다른 이름으로 저장",
    savePassword: "암호를 걸어 저장",
    extract: "추출",
    exportPng: "PNG 로 내보내기",
    split: "분할",
    print: "인쇄",
    undo: "되돌리기",
    redo: "다시 실행",
    selectAll: "모두 선택",
    clearSelection: "선택 해제",
    delete: "삭제",
    rotateLeft: "왼쪽으로 회전",
    rotateRight: "오른쪽으로 회전",
    moveFront: "맨 앞으로",
    moveUp: "한 칸 앞으로",
    moveDown: "한 칸 뒤로",
    moveBack: "맨 뒤로",
    find: "찾기",
    copy: "복사",
    findNext: "다음",
    findPrev: "이전",
    close: "닫기",
    organize: "페이지 정리",
    zoomIn: "확대",
    zoomOut: "축소",
    zoomAuto: "자동",
    fitWidth: "폭 맞춤",
    fitPage: "쪽 맞춤",
    actualSize: "실제 크기",
    prevPage: "이전 페이지",
    nextPage: "다음 페이지",
    quit: "끝내기",
  },

  tooltip: {
    extract: "선택한 페이지만 새 PDF 로 저장",
    organize: "페이지를 크게 펼쳐 놓고 순서를 정리",
  },

  menu: {
    file: "파일",
    recent: "최근 파일",
    noRecent: "최근 파일 없음",
    edit: "편집",
    page: "페이지",
    view: "보기",
  },

  sidebar: {
    title: "페이지",
    outline: "목차",
    count: (n: number) => `${n}쪽`,
    selected: (n: number) => `${n}쪽 선택`,
  },

  outline: {
    add: "지금 보는 쪽을 목차에 추가",
    addChild: "하위 항목 추가",
    retarget: "지금 보는 쪽으로 바꾸기",
    rename: "이름 바꾸기",
    indent: "들여쓰기",
    outdent: "내어쓰기",
    remove: "목차에서 삭제",
    newTitle: (n: number) => `${n}쪽`,
    gone: "지운 쪽",
    empty: "목차가 없습니다",
    emptyHint: "지금 보는 쪽을 넣으려면 위의 + 를 누르세요",
  },

  empty: {
    title: "PDF 를 여기로 끌어 놓으세요",
    body: "여러 개를 놓으면 놓은 순서대로 합칩니다. JPG, PNG 이미지는 한 장씩 A4 페이지가 됩니다.",
    pick: "파일 선택",
    recent: "최근 파일",
  },

  drop: {
    add: "놓으면 문서 끝에 추가합니다",
    insert: (n: number) => `놓으면 ${n}쪽 앞에 끼워 넣습니다`,
  },

  find: {
    placeholder: "문서에서 찾기",
    none: "결과 없음",
    count: (i: number, n: number) => `${i} / ${n}`,
  },

  zoom: {
    percent: (p: number) => `${p}%`,
    page: (i: number, n: number) => `${i} / ${n}`,
  },

  split: {
    title: "PDF 분할",
    byCount: "N쪽씩 나누기",
    every: "쪽씩",
    byRange: "범위대로 나누기",
    rangeHint: "예: 1-3, 4-10, 11-   쉼표로 나눈 범위마다 파일 하나",
    folder: "저장 폴더",
    browse: "찾아보기",
    prefix: "파일 이름 앞부분",
    preview: (files: number, pages: number) => `파일 ${files}개가 만들어집니다 (전체 ${pages}쪽)`,
    run: "분할",
    done: (n: number) => `파일 ${n}개를 만들었습니다`,
    overwrite: (n: number) => `이미 있는 파일 ${n}개를 덮어씁니다. 계속할까요?`,
    noFolder: "저장 폴더를 고르세요",
    noPrefix: "파일 이름 앞부분을 입력하세요",
  },

  ranges: {
    invalid: (part: string) => `'${part}' 은(는) 올바른 범위가 아닙니다. 예: 1-3, 5, 8-`,
    outOfBounds: (part: string, n: number) => `'${part}': 1~${n} 안에서, 앞 번호가 뒤 번호보다 크지 않게 입력하세요`,
    empty: "범위를 입력하세요. 예: 1-3, 5, 8-",
  },

  password: {
    openTitle: "암호가 걸린 문서",
    openBody: (name: string) => `${name} 을(를) 열려면 암호를 입력하세요.`,
    wrong: "암호가 맞지 않습니다. 다시 입력하세요.",
    field: "암호",
    confirm: "암호 확인",
    open: "열기",
    cancel: "취소",
    saveTitle: "암호를 걸어 저장",
    saveBody: "저장한 파일을 열 때 이 암호를 물어봅니다. 지금 열어 둔 문서에는 암호가 걸리지 않습니다.",
    mismatch: "두 암호가 다릅니다",
    save: "저장",
    saved: "암호를 걸어 저장했습니다",
  },

  dialog: {
    pdfFilter: "PDF",
    openFilter: "PDF, 이미지",
    openTitle: "열기 (여러 개를 고르면 합쳐서 엽니다)",
    addTitle: "문서 끝에 붙일 파일",
    pngFolder: (n: number) => `${n}쪽을 PNG 로 저장할 폴더`,
    unsaved: "바뀐 내용을 저장할까요?",
    save: "저장",
    discard: "저장 안 함",
    cancel: "취소",
    pngOverwrite: (n: number) => `같은 이름의 파일 ${n}개를 덮어씁니다. 계속할까요?`,
    extractSuffix: "_추출",
    passwordSuffix: "_암호",
  },

  toast: {
    saved: "저장했습니다",
    savedAs: (name: string) => `${name} 로 저장했습니다`,
    deleted: (n: number) => `${n}쪽을 삭제했습니다. 되돌리려면 Ctrl+Z`,
    added: (n: number) => `${n}쪽을 추가했습니다`,
    extracted: (n: number, name: string) => `${n}쪽을 ${name} 로 저장했습니다`,
    png: (n: number) => `PNG ${n}장을 저장했습니다`,
    cannotDeleteAll: "모든 페이지를 지울 수는 없습니다. 한 쪽 이상 남겨 두세요",
    printing: (n: number) => `${n}쪽을 인쇄 준비 중입니다`,
  },

  error: {
    title: "문제가 생겼습니다",
    open: (name: string) => `${name} 을(를) 열지 못했습니다.`,
    save: (name: string) => `${name} 에 저장하지 못했습니다.`,
    kinds: {
      needPassword: "암호가 필요합니다.",
      wrongPassword: "암호가 맞지 않습니다.",
      invalid: "손상되었거나 PDF·이미지가 아닌 파일입니다.",
      empty: "페이지가 없는 문서입니다.",
      io: "파일을 읽거나 쓰지 못했습니다. 다른 프로그램에서 열려 있으면 닫고 다시 시도하세요.",
      pdf: "PDF 를 처리하지 못했습니다.",
      internal: "내부 오류가 났습니다. 다시 시도하세요.",
    } as Record<string, string>,
  },
} as const;

export const t = ko;

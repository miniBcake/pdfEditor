/** 개발용 가짜 엔진: 브라우저에서 화면만 다듬을 때 쓴다. 배포 빌드에는 들어가지 않는다 (api.ts 의 import.meta.env.DEV). */
import type { Api, Opened } from "../lib/api";
import type { Platform } from "../lib/platform";

let recent = ["예시\\a-report.pdf", "예시\\b-contract.pdf"];

export const mockPlatform: Platform = {
  pickFiles: async () => ["예시\\a-report.pdf", "예시\\b-contract.pdf"],
  pickImage: async () => "예시\\sign.png",
  pickSave: async (_t, d) => d,
  pickFolder: async () => "예시",
  confirmUnsaved: async (name) => (window.confirm(`${name} 저장할까요?`) ? "save" : "discard"),
  confirm: async (text) => window.confirm(text),
  offerDefaultApp: async () => window.confirm("PDF 기본 앱으로 설정할까요?"),
  error: async (text, detail) => window.alert(`${text}\n${detail ?? ""}`),
  getRecent: async () => recent,
  setRecent: async (p) => {
    recent = p;
  },
  setTitle: (title) => {
    document.title = title;
  },
  close: () => {},
  onCloseRequested: () => {},
  onFileDrop: () => {},
  onOpenFiles: () => {},
};

let next = 1;
const docs = new Map<number, { name: string; sizes: [number, number][] }>();

function svgPage(label: string, w: number, h: number, rot: number) {
  const [W, H] = rot % 180 ? [h, w] : [w, h];
  const body = `<rect width="${w}" height="${h}" fill="#fff"/>
    <text x="60" y="110" font-family="Helvetica" font-size="44" fill="#111">${label}</text>
    ${Array.from({ length: 14 }, (_, i) => `<rect x="60" y="${170 + i * 36}" width="${w - 120 - (i % 3) * 60}" height="10" rx="5" fill="#d8dbe0"/>`).join("")}
    <rect x="60" y="${h - 120}" width="${w - 120}" height="40" fill="#2f6fde"/>`;
  const tf = rot === 90 ? `translate(${h} 0) rotate(90)` : rot === 180 ? `translate(${w} ${h}) rotate(180)` : rot === 270 ? `translate(0 ${w}) rotate(270)` : "";
  return `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><g transform="${tf}">${body}</g></svg>`)}`;
}

export const mockApi: Api = {
  async openFile(path): Promise<Opened> {
    await new Promise((r) => setTimeout(r, 120));
    const name = path.split(/[\\/]/).pop() ?? path;
    const n = name.startsWith("b") ? 3 : 12;
    const sizes = Array.from({ length: n }, (_, i) => (i === 4 ? [842, 595] : [595, 842]) as [number, number]);
    const src = next++;
    docs.set(src, { name, sizes });
    return { src, sizes, locked: name.startsWith("b"), signed: false };
  },
  async closeSources(srcs) {
    srcs.forEach((s) => docs.delete(s));
  },
  async findText(pages, query) {
    return pages.flatMap((p, row) =>
      `${docs.get(p.src)?.name[0].toUpperCase()} ${p.index + 1}`.toLowerCase().includes(query.toLowerCase())
        ? [{ row, rect: [0.1, 0.08, 0.32, 0.14] as [number, number, number, number] }]
        : [],
    );
  },
  async pageText(p) {
    // svgPage 의 제목 글자 자리 (x=60, 기준선 y=110, 44pt)
    const text = `${docs.get(p.src)?.name[0].toUpperCase()} ${p.index + 1}`;
    // 회색 본문 줄 두 개에도 글자를 깔아 여러 줄 복사를 본다
    const body = (i: number) => ({
      text: `${text} 본문 ${i + 1}번째 줄입니다`,
      rect: [60 / p.w, (166 + i * 36) / p.h, (p.w - 60 - (i % 3) * 60) / p.w, (184 + i * 36) / p.h] as [number, number, number, number],
      vertical: false,
    });
    // 왼쪽 여백에 세로 줄 하나 (책등 글씨처럼)
    const side = { text: "세로 글씨 OCR", rect: [20 / p.w, 160 / p.h, 38 / p.w, 394 / p.h] as [number, number, number, number], vertical: true };
    return [{ text, rect: [60 / p.w, 78 / p.h, (60 + text.length * 26) / p.w, 112 / p.h], vertical: false }, body(0), body(1), side];
  },
  async outline(src) {
    // 첫 파일에만 목차가 있는 것처럼 (하위 항목 · 대상 없는 묶음 포함)
    if (src !== Math.min(...docs.keys())) return [];
    const n = docs.get(src)?.sizes.length ?? 0;
    return [
      { title: "1. 개요", index: 0, children: [{ title: "1.1 배경", index: 1, children: [] }, { title: "1.2 목표", index: 2, children: [] }] },
      { title: "2. 본문", index: 3, children: [] },
      { title: "부록", index: null, children: [{ title: "부록 A", index: n - 1, children: [] }] },
    ];
  },
  async pageInfo(p) {
    if (p.index !== 0) return { links: [], notes: [], fields: [] };
    const at = (x: number, y: number, w: number, h: number) => [x / 595, y / 842, (x + w) / 595, (y + h) / 842] as [number, number, number, number];
    const field = (annot: number, kind: "text" | "multiline" | "check" | "radio" | "choice", name: string, rect: ReturnType<typeof at>, value = "") => ({ annot, kind, name, rect, value, options: kind === "choice" ? ["개발", "영업"] : [] });
    return {
      links: [
        { annot: 0, rect: at(60, 275, 200, 14), page: 2, url: null },
        { annot: 1, rect: at(60, 311, 200, 14), page: null, url: "https://example.com/" },
        { annot: 2, rect: at(60, 347, 200, 14), page: null, url: null },
      ],
      notes: [{ annot: 3, rect: at(540, 60, 18, 18), text: "원래 있던 메모" }],
      fields: [field(4, "text", "이름", at(60, 440, 180, 22), "홍길동"), field(5, "check", "동의", at(260, 442, 18, 18)), field(6, "radio", "성별", at(300, 442, 18, 18), "on"), field(7, "radio", "성별", at(330, 442, 18, 18)), field(8, "choice", "부서", at(360, 440, 120, 22), "영업"), field(9, "multiline", "비고", at(60, 475, 420, 60))],
    };
  },
  async pageImages(p) {
    return [{ object: 0, rect: [60 / p.w, (p.h - 120) / p.h, (p.w - 60) / p.w, (p.h - 80) / p.h] }];
  },
  fontNames: async () => ["굴림", "궁서", "맑은 고딕", "바탕", "Arial", "Georgia"],
  async editPage(p) {
    await new Promise((r) => setTimeout(r, 200));
    const src = next++;
    docs.set(src, { name: "edited", sizes: [[p.w, p.h]] });
    return { src, sizes: [[p.w, p.h]], locked: false, signed: false };
  },
  async savePdf(_p, options) {
    console.info("savePdf", JSON.stringify({ ...options, pages: _p }));
    await new Promise((r) => setTimeout(r, 700));
    return 1234567;
  },
  async compose(pages) {
    const src = next++;
    const sizes = pages.map((p) => [p.w, p.h] as [number, number]);
    docs.set(src, { name: "composed", sizes });
    return { src, sizes, locked: false, signed: false };
  },
  async saveDocx() {},
  officeApps: async () => ({ word: true, excel: true, powerpoint: true }),
  async exportImage() {},
  async openUrl(_p, annot) {
    console.info("openUrl", annot);
  },
  async readPicture() {
    const c = document.createElement("canvas");
    c.width = 300;
    c.height = 120;
    const x = c.getContext("2d")!;
    x.font = "italic 72px serif";
    x.fillText("Hong", 40, 84);
    return { png: c.toDataURL().split(",")[1], w: 300, h: 120 };
  },
  async version() {
    return "개발";
  },
  async openLink(kind) {
    window.alert(`열기: ${kind}`);
  },
  async launchFiles() {
    return new URLSearchParams(location.search).get("doc") === "2" ? ["예시\\a-report.pdf", "예시\\b-contract.pdf"] : new URLSearchParams(location.search).has("doc") ? ["예시\\a-report.pdf"] : [];
  },
  // ?default 를 붙이면 아직 기본 앱이 아닌 것처럼
  defaultApp: async () => (new URLSearchParams(location.search).has("default") ? false : null),
  async openDefaultApps() {
    console.info("openDefaultApps");
  },
  async pathsExist(paths) {
    return paths.map(() => true);
  },
  pageUrl(p) {
    return svgPage(`${docs.get(p.src)?.name[0].toUpperCase()} ${p.index + 1}`, p.w, p.h, p.rot);
  },
};

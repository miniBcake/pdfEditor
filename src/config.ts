/** 동작에 쓰는 수치. 화면 모양(색·간격)은 styles/tokens.css, 문구는 i18n/ko.ts. */
export const config = {
  /** 100% 배율에서 1pt 당 CSS 픽셀 */
  pxPerPt: 96 / 72,
  /** '자동' 배율 = 폭 맞춤이되 이 배율을 넘지 않는다 (큰 모니터에서 페이지가 지나치게 커지지 않게) */
  autoMaxZoom: 1.5,
  minZoom: 0.1,
  maxZoom: 8,
  zoomStep: 1.2,
  zoomPresets: [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4],
  /** 뷰어 페이지 사이 · 가장자리 여백 (px) */
  pageGap: 20,
  /** 화면 밖으로 미리 그려 둘 페이지 수 */
  overscan: 2,
  /** 썸네일 긴 변 (CSS px) */
  thumbSize: 132,
  /** 페이지 정리 화면의 썸네일 긴 변 */
  gridThumbSize: 180,
  /** 그림 품질을 위해 렌더 배율을 이 단위로 반올림한다 (같은 그림을 캐시에서 다시 쓰기 쉽게) */
  renderScaleStep: 0.25,
  printDpi: 200,
  imageDpis: [96, 150, 200, 300, 600],
  imageDpi: 200,
  jpgQuality: 85,
  highlightColors: [
    [1, 0.87, 0.25],
    [0.6, 0.93, 0.52],
    [0.52, 0.85, 1],
    [1, 0.66, 0.78],
  ],
  textColors: [
    [0.07, 0.08, 0.1],
    [0.8, 0.14, 0.1],
    [0.11, 0.32, 0.8],
  ],
  textSizes: [9, 10, 11, 12, 14, 16, 18, 24, 32],
  textSize: 12,
  /** 메모 아이콘 한 변 (pt) */
  noteSize: 20,
  /** 서명을 놓을 때 처음 폭 (pt) */
  signWidth: 140,
  /** 글상자 줄 높이 (글자 크기의 배수). 엔진 marks.rs 의 LINE 과 같아야 저장한 모습이 화면과 같다 */
  textLine: 1.4,
  recentMax: 8,
  toastMs: 2600,
  settingsFile: "settings.json",
  pdfExtensions: ["pdf"],
  imageExtensions: ["png", "jpg", "jpeg", "bmp", "gif", "tif", "tiff", "webp"],
  officeExtensions: { word: ["doc", "docx", "rtf"], excel: ["xls", "xlsx"], powerpoint: ["ppt", "pptx"] },
} as const;

/** 이 PC 에 깔린 Office 로 열 수 있는 확장자. 시작할 때 한 번 채운다 */
let office: string[] = [];
export function setOffice(apps: { word: boolean; excel: boolean; powerpoint: boolean }) {
  const e = config.officeExtensions;
  office = [...(apps.word ? e.word : []), ...(apps.excel ? e.excel : []), ...(apps.powerpoint ? e.powerpoint : [])];
}

export const openableExtensions = (): string[] => [...config.pdfExtensions, ...config.imageExtensions, ...office];

const ext = (path: string) => path.split(".").pop()?.toLowerCase() ?? "";
export const isOpenable = (path: string) => openableExtensions().includes(ext(path));
export const isImage = (path: string) => (config.imageExtensions as readonly string[]).includes(ext(path));

export function isPdf(path: string) {
  return path.toLowerCase().endsWith(".pdf");
}

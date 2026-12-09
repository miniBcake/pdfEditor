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
  pngDpi: 200,
  recentMax: 8,
  toastMs: 2600,
  settingsFile: "settings.json",
  pdfExtensions: ["pdf"],
  imageExtensions: ["png", "jpg", "jpeg", "bmp", "gif", "tif", "tiff", "webp"],
} as const;

export const openableExtensions = [...config.pdfExtensions, ...config.imageExtensions];

export function isOpenable(path: string) {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return (openableExtensions as readonly string[]).includes(ext);
}

export function isPdf(path: string) {
  return path.toLowerCase().endsWith(".pdf");
}

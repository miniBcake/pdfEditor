/** 쪽마다 한 번만 읽으면 되는 것(글자 · 링크와 양식 · 그림 자리). src 는 세션마다 새 번호라 문서끼리 섞이지 않는다. */
import { useEffect, useState } from "react";
import { api, type ImageInfo, originOf, type Page, type PageInfo, type TextRun } from "./api";

type Key = { src: number; index: number };

function cached<T>(read: (p: Page) => Promise<T>, at: (p: Page) => Key) {
  const map = new Map<string, Promise<T | null>>();
  return {
    map,
    key: (p: Page) => `${at(p).src}:${at(p).index}`,
    get(p: Page) {
      const key = this.key(p);
      // 실패는 담아 두지 않아 다음에 다시 읽는다
      if (!map.has(key)) map.set(key, read(p).catch(() => (map.delete(key), null)));
      return map.get(key)!;
    },
  };
}

const self = (p: Page): Key => ({ src: p.src, index: p.index });
export const texts = cached<TextRun[]>((p) => api.pageText(p), self);
export const images = cached<ImageInfo[]>((p) => api.pageImages(p), self);
export const infos = cached<PageInfo>((p) => api.pageInfo(p), originOf);

/** 닫은 원본의 것을 버린다 */
export function forget(srcs: Iterable<number>) {
  const gone = new Set(srcs);
  for (const { map } of [texts, images, infos]) for (const key of map.keys()) if (gone.has(Number(key.split(":")[0]))) map.delete(key);
}

/** on 이 거짓이면 읽지 않는다 */
export function usePageData<T>(store: { key(p: Page): string; get(p: Page): Promise<T | null> }, page: Page, on = true): T | null {
  const key = store.key(page);
  const [data, setData] = useState<{ key: string; value: T | null } | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void store.get(page).then((value) => live && setData({ key, value }));
    return () => {
      live = false;
    };
  }, [store, key, on]); // eslint-disable-line react-hooks/exhaustive-deps
  return on && data?.key === key ? data.value : null;
}

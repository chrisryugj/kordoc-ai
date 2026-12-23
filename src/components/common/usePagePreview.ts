/**
 * 한글 문서 쪽 그림을 쪽 더미(PageStack)에 대 주는 훅 — 문서를 열고, 화면에 보이는 쪽만 그려 Blob 주소로 들고 있는다.
 * 그리는 엔진은 kordoc 조판(엔진이 짜 둔 쪽 SVG)이 기본, rhwp(화면 안 일꾼)를 넘길 수도 있다.
 *
 * - 새 문서를 열어도 이미 그린 쪽은 새 쪽이 올 때까지 그대로 둔다 (실시간 미리보기가 깜박이지 않게)
 * - 들고 있는 SVG 가 BUDGET 을 넘으면 지금 보는 곳에서 먼 쪽부터 버린다 (다시 보이면 또 그린다)
 * - 쪽 그리기가 실패하면 error 가 차고, 호출부가 엔진 렌더로 넘어간다
 * - mark(쪽, 글): 그 쪽을 다시 그리며 글 뒤에 밝은 상자를 깐다 (점검 지적으로 가기). 다른 쪽을 고르면 앞 쪽은 상자 없이 다시
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { PagePreview } from "../../lib/contract";
import type { RhwpMeta } from "../../lib/rhwp-preview";
import { KordocPreview, type PageEngine, type PreviewSource } from "../../lib/kordoc-preview";
import { PAGE_BUDGET as BUDGET } from "./page-budget";
import { markText } from "../../lib/svg-annotate";

interface Held { url: string; size: number; gen: number; width: number; height: number; mark?: string }

export function usePagePreview(make: () => PageEngine = () => new KordocPreview()) {
  const engine = useRef<PageEngine | null>(null);
  const held = useRef(new Map<number, Held>());
  const gen = useRef(0);
  /** 열기 답을 기다리는 문서 수 — 그동안 온 쪽 실패는 앞 문서 몫이다 */
  const opening = useRef(0);
  const meta = useRef<(RhwpMeta & { gen: number }) | null>(null);
  const wanted = useRef<number[]>([]);
  const pumping = useRef(false);
  const marked = useRef<{ page: number; text: string } | null>(null);
  const markOf = (n: number) => (marked.current?.page === n ? marked.current.text : undefined);
  const [doc, setDoc] = useState<RhwpMeta | null>(null);
  const [pages, setPages] = useState<Record<number, PagePreview>>({});
  const [error, setError] = useState("");

  const publish = () => {
    const out: Record<number, PagePreview> = {};
    held.current.forEach((h, n) => { out[n] = { page: n, width: h.width, height: h.height, data_url: h.url }; });
    setPages(out);
  };

  const drop = (n: number) => {
    const h = held.current.get(n);
    if (h) URL.revokeObjectURL(h.url);
    held.current.delete(n);
  };

  const put = (n: number, blob: Blob, m: RhwpMeta & { gen: number }, mark?: string) => {
    drop(n);
    held.current.set(n, { url: URL.createObjectURL(blob), size: blob.size, gen: m.gen, width: m.sizes[(n - 1) * 2], height: m.sizes[(n - 1) * 2 + 1], ...(mark ? { mark } : {}) });
    let total = 0;
    held.current.forEach((h) => { total += h.size; });
    if (total > BUDGET) {
      const keep = new Set(wanted.current);
      const center = wanted.current[0] ?? n;
      const far = [...held.current.keys()].filter((p) => !keep.has(p)).sort((a, b) => Math.abs(b - center) - Math.abs(a - center));
      for (const p of far) {
        if (total <= BUDGET) break;
        total -= held.current.get(p)!.size;
        drop(p);
      }
    }
    publish();
  };

  // 보고 싶은 쪽을 앞에서부터 하나씩 (목록이 바뀌면 다음 쪽부터 새 목록을 따른다)
  const pump = useCallback(async () => {
    if (pumping.current) return;
    pumping.current = true;
    try {
      for (;;) {
        const m = meta.current;
        if (!m || !engine.current) break;
        const n = wanted.current.find((p) => p <= m.pageCount && (held.current.get(p)?.gen !== m.gen || held.current.get(p)?.mark !== markOf(p)));
        if (n == null) break;
        const mark = markOf(n);
        let blob: Blob;
        try {
          blob = await engine.current.render(n - 1);
          if (mark) blob = new Blob([markText(await blob.text(), mark)], { type: "image/svg+xml" });
        } catch (e) {
          // 그사이 다른 문서를 열었으면 이 실패는 앞 문서 몫이다(새 문서에는 없는 뒤쪽 쪽을 청한 것 등): 여기서 끝내면
          // 새 문서를 열 때·그 뒤 보이는 쪽을 알릴 때 부른 펌프는 "도는 중"이라 그냥 돌아갔으므로, 새 문서의 쪽을 스크롤할 때까지 그리지 않는다
          if (meta.current !== m) continue;
          // 새 문서를 열려고 앞 열기를 끊은 것은 실패가 아니다 (작성실이 "취소했습니다" 를 실패로 보고 그림 미리보기로 바꾼 뒤 돌아오지 않았다)
          // 새 문서를 여는 중에 온 앞 문서 쪽의 실패도 오류가 아니다: 작성실은 error 를 보면 그림 미리보기로 바꾸고 돌아오지 않아,
          // 글을 고쳐 새 판을 여는 사이 앞 판의 쪽 하나가 실패한 것만으로 그 뒤 초안이 모두 앞 몇 쪽 그림으로만 보였다.
          // 열기가 끝나면 그 문서로 펌프를 다시 돌리고, 열기가 실패하면 호출부가 그 실패를 받는다
          if (!(e instanceof Error && e.name === "AbortError") && !opening.current) setError(e instanceof Error ? e.message : String(e));
          break;
        }
        if (meta.current === m) put(n, blob, m, mark);
      }
    } finally {
      pumping.current = false;
    }
  }, []);

  /** 문서 열기 — 더 나중에 연 문서가 있으면 이 결과는 버린다(false) */
  const open = useCallback(async (src: PreviewSource, opts?: { password?: string }): Promise<boolean> => {
    const my = ++gen.current;
    engine.current ??= make();
    opening.current++;
    const m = await engine.current.open(src, opts).finally(() => { opening.current--; });
    if (my !== gen.current) return false;
    meta.current = { ...m, gen: my };
    for (const n of [...held.current.keys()]) if (n > m.pageCount) drop(n);
    publish();
    setError("");
    setDoc(m);
    void pump();
    return true;
    // 엔진 고르기(make)는 처음 한 번 — 바꿔 쓰려면 다른 훅을 쓴다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pump]);

  /** 쪽 더미가 알려 주는 보이는 쪽 (가까운 순) */
  const need = useCallback((nums: number[]) => {
    wanted.current = nums;
    void pump();
  }, [pump]);

  /** 그 쪽의 글을 밝게 칠해 다시 그린다 (null 이면 칠한 쪽을 원래대로) */
  const mark = useCallback((page: number, text: string | null) => {
    marked.current = text ? { page, text } : null;
    void pump();
  }, [pump]);

  /** 일꾼(WASM)을 끝내고 그린 쪽을 버린다 — 숨겨 둔 문서용. 쪽 수·크기는 남겨 자리는 그대로, 다시 보려면 open */
  const close = useCallback(() => {
    gen.current++;
    meta.current = null;
    engine.current?.dispose();
    engine.current = null;
    held.current.forEach((h) => URL.revokeObjectURL(h.url));
    held.current.clear();
    setPages({});
    setError("");
  }, []);

  useEffect(() => () => {
    gen.current++;
    meta.current = null;
    engine.current?.dispose();
    engine.current = null;
    held.current.forEach((h) => URL.revokeObjectURL(h.url));
    held.current.clear();
  }, []);

  return { pageCount: doc?.pageCount ?? 0, sizes: doc?.sizes ?? null, pages, need, open, close, mark, error };
}

/** 나란히 비교의 한 칸 — 문서 쪽을 실제 모양으로 그리고(HWP·HWPX 는 kordoc 조판, PDF 는 엔진 렌더) 바뀐 곳 상자를 겹친다
 *
 * 상자 자리(엔진 compare_visual)도 같은 kordoc 조판의 쪽 SVG 에서 잰다 — 쪽 나눔·글자 자리가 그림과 맞는다.
 *
 * 상자 좌표는 쪽 비율(엔진 compare_visual)이라 배율과 상관없다. 칸 자체가 끌어다 놓는 자리라 그 칸 문서만 바꿀 수 있다.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PagePreview, VisualMark, VisualSide } from "../../lib/contract";
import { rpc, errorText } from "../../lib/rpc";
import { baseName, formatOf, toRanges } from "../../lib/format";
import { useApp } from "../../state/app";
import { PageStack } from "../common/PageStack";
import { usePagePreview } from "../common/usePagePreview";
import { pagesToDrop } from "../common/page-budget";
import { FormatBadge } from "../common/FormatBadge";
import { Note } from "../common/Status";

export function ComparePane({ id, label, path, side, active, onPick, scrollTo, follow, onView, onLead, zoom }: {
  id: string;
  label: string;
  path: string;
  side: VisualSide;
  /** 고른 바뀜 (그 상자를 진하게) */
  active: number | null;
  onPick: (change: number) => void;
  scrollTo: { page: number; frac?: number; nonce: number } | null;
  follow: { page: number; frac: number; nonce: number } | null;
  onView: (page: number, frac: number) => void;
  /** 마우스·키보드가 이 칸에 있다 (같이 넘기기의 앞장) */
  onLead: () => void;
  zoom: number | "fit";
}) {
  const { dragTarget } = useApp();
  const kp = usePagePreview();
  /** kordoc: 엔진이 짜 둔 쪽 SVG · png: 엔진 렌더(PDF, 또는 미리보기를 못 연 한글 문서 — 같은 kordoc 조판이라 상자가 맞는다) */
  const [engine, setEngine] = useState<"kordoc" | "png" | null>(null);
  const [pages, setPages] = useState<Record<number, PagePreview>>({});
  const [error, setError] = useState("");
  const inflight = useRef(new Set<number>());
  const fmt = formatOf(path);
  const pageCount = side.pages.length;

  // 쪽 수는 엔진이 같은 조판으로 센 값 (상자 쪽 번호와 같다)
  useEffect(() => {
    inflight.current.clear();
    setPages({});
    setError("");
    if (fmt !== "hwp" && fmt !== "hwpx") { setEngine("png"); return; }
    let cancelled = false;
    kp.open({ path })
      .then((ok) => { if (!cancelled && ok) setEngine("kordoc"); })
      .catch(() => { if (!cancelled) setEngine("png"); });
    return () => { cancelled = true; kp.close(); setEngine(null); };
    // 문서마다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  useEffect(() => { if (kp.error) setEngine("png"); }, [kp.error]);

  /** 지금 보이는 쪽 (가까운 순) — 들고 있는 쪽 그림이 상한을 넘으면 여기서 먼 쪽부터 버린다 */
  const wanted = useRef<number[]>([]);
  /** 쪽 그림을 받는 고리 하나 (그 고리가 받는 문서). 부를 때마다 따로 돌던 때는 스크롤로 지나친 범위를 다 받은 뒤에야 멈춘 자리를 받았다(문서 보기와 같은 고침) */
  const pumping = useRef<string | null>(null);
  const need = useCallback(async (nums: number[]) => {
    wanted.current = nums;
    if (pumping.current === path) return;
    pumping.current = path;
    const maxWidth = Math.round(Math.min(1800, 900 * (window.devicePixelRatio || 1)));
    try {
      for (;;) {
        // 지금 보이는 쪽(가까운 순) 가운데 아직 받지 않은 것부터 4쪽씩
        const chunk = wanted.current.filter((n) => !inflight.current.has(n)).slice(0, 4);
        if (!chunk.length || pumping.current !== path) return;
        chunk.forEach((n) => inflight.current.add(n));
        try {
          const r = await rpc("render_pages", { path, pages: toRanges(chunk), max_width: maxWidth });
          setPages((prev) => {
            const next = { ...prev };
            for (const p of r.pages) next[p.page] = p;
            // 버린 쪽은 다시 보이면 또 그려 달라고 한다
            for (const n of pagesToDrop(new Map(Object.values(next).map((p) => [p.page, p.data_url.length])), wanted.current)) { delete next[n]; inflight.current.delete(n); }
            return next;
          });
        } catch (e) {
          chunk.forEach((n) => inflight.current.delete(n));
          setError(errorText(e));
          return;
        }
      }
    } finally {
      if (pumping.current === path) pumping.current = null;
    }
  }, [path]);

  const byPage = useMemo(() => {
    const m = new Map<number, VisualMark[]>();
    for (const x of side.marks) m.set(x.page, [...(m.get(x.page) ?? []), x]);
    return m;
  }, [side]);

  const overlay = useCallback((n: number) => (byPage.get(n) ?? []).map((m, i) => (
    <button
      key={i}
      type="button"
      tabIndex={-1}
      className="kd-cmp-mark"
      data-kind={m.kind}
      data-active={active === m.change || undefined}
      style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, width: `${m.w * 100}%`, height: `${m.h * 100}%` }}
      onClick={() => onPick(m.change)}
      aria-label={m.kind === "gap" ? "다른 문서에만 있는 내용 자리" : "바뀐 곳"}
    />
  )), [byPage, active, onPick]);

  // 쪽 크기를 PageStack 의 pt 로 (엔진 단위: 한글 문서는 96dpi px, PDF 는 pt)
  const sizes = useMemo(() => {
    const k = fmt === "pdf" ? 1 : 72 / 96;
    const a = new Float32Array(pageCount * 2);
    side.pages.forEach((p, i) => { a[i * 2] = p.width * k; a[i * 2 + 1] = p.height * k; });
    return a;
  }, [side, pageCount, fmt]);

  return (
    <section className="kd-cmp-pane" data-drop={id} data-over={dragTarget === id} aria-label={label} onMouseEnter={onLead} onFocus={onLead}>
      <header className="kd-cmp-pane-head">
        <span className="kd-label">{label}</span>
        <FormatBadge format={fmt} />
        <span className="kd-cmp-pane-name" title={path}>{baseName(path)}</span>
      </header>
      {error ? <div className="p-4"><Note tone="err">쪽 그림을 그리지 못했습니다: {error}</Note></div> : (
        engine === "kordoc"
          ? <PageStack label={`${label} 쪽 미리보기`} pageCount={kp.pageCount} sizes={kp.sizes} pages={kp.pages} onNeed={kp.need} zoom={zoom} scrollTo={scrollTo} follow={follow} onView={onView} overlay={overlay} maxFit={1200} />
          : <PageStack label={`${label} 쪽 미리보기`} pageCount={pageCount} sizes={sizes} pages={pages} onNeed={engine === "png" ? need : undefined} zoom={zoom} scrollTo={scrollTo} follow={follow} onView={onView} overlay={overlay} maxFit={1200} />
      )}
    </section>
  );
}

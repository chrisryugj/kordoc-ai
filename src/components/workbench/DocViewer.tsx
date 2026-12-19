/** 가운데 미리보기 — 쪽 그림(보이는 쪽만) 또는 글 보기(convert)
 *
 * HWP·HWPX 쪽 그림은 kordoc 조판(엔진이 한 번 짜 둔 쪽 SVG — 쪽 다듬기·PDF 와 같은 조판, 한컴 PDF 쪽 수에 가장 가깝다)으로 그린다.
 * kordoc 이 못 그리면 rhwp(화면 안 일꾼), 그것도 안 되면 글 보기. PDF·이미지는 엔진 렌더(render_pages, PNG).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Minus, Plus, ScanText } from "lucide-react";
import type { DocInfo, PagePreview } from "../../lib/contract";
import { useApp, type CopyOf, type OpenDoc } from "../../state/app";
import { rpc, errorText } from "../../lib/rpc";
import { stem, toRanges } from "../../lib/format";
import { useTask } from "../../hooks/useTask";
import { Button } from "../ui/Button";
import { MarkdownViewer } from "../ui/MarkdownViewer";
import { PageStack } from "../common/PageStack";
import { usePagePreview } from "../common/usePagePreview";
import { pagesToDrop } from "../common/page-budget";
import { RhwpPreview, rhwpWorth } from "../../lib/rhwp-preview";
import { Seg } from "../common/Field";
import { Empty, ErrorLine, Note, Working } from "../common/Status";

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** 도구가 만든 사본을 볼 때 맨 위 띠: 무엇을 한 사본인지, 원본은 그대로라는 것, 원본으로 가기 */
function CopyBanner({ copyOf }: { copyOf: CopyOf }) {
  const { openDocs } = useApp();
  return (
    <div className="kd-copy-banner" role="note">
      <Copy size={14} aria-hidden="true" className="flex-none" />
      <span className="kd-small min-w-0 text-pretty"><b>{copyOf.what}</b>입니다. 원본({stem(copyOf.path)})은 그대로 있습니다.</span>
      {/* 점검 지적을 눌러 연 사본이면 지적 목록이 원본 탭의 점검에 있다: 그리로 돌아가는 길로 알린다 */}
      {copyOf.review
        ? <button type="button" className="kd-link kd-small flex-none" data-tip="원본 탭의 점검 결과 목록으로 갑니다. 다음 지적을 누르면 이 사본의 그 쪽으로 다시 옵니다" onClick={() => openDocs([copyOf.path], { tool: "review" })}>점검 결과로 돌아가기</button>
        : <button type="button" className="kd-link kd-small flex-none" onClick={() => openDocs([copyOf.path])}>원본 보기</button>}
    </div>
  );
}

/** live: 지금 문서·바로 전 문서만 쪽 그림 일꾼과 쪽 그림을 들고 있는다. 아니면 놓았다가 다시 보일 때 처음처럼 연다 */
export function DocViewer({ doc, info, scrollTo, live, onPageCount }: {
  doc: OpenDoc; info: DocInfo; scrollTo: { page: number; nonce: number; mark?: string } | null; live: boolean; onPageCount: (n: number) => void;
}) {
  const [mode, setMode] = useState<"pages" | "text">(info.has_layout ? "pages" : "text");
  const [pages, setPages] = useState<Record<number, PagePreview>>({});
  const [pageCount, setPageCount] = useState(info.page_count ?? 1);
  const [current, setCurrent] = useState(1);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [renderError, setRenderError] = useState("");
  /** 암호 문서인데 쪽 모양을 못 그렸다 (rhwp·엔진 렌더가 아직 암호를 못 푼다) → 글 보기만 */
  const [pagesOff, setPagesOff] = useState(false);
  /** 쪽 그림을 누가 그리나 — kordoc(한글 문서) · rhwp(kordoc 이 못 그린 한글 문서) · png(PDF·그림, 엔진 렌더). null 은 아직 정하는 중 */
  const [engine, setEngine] = useState<"kordoc" | "rhwp" | "png" | null>(null);
  const kp = usePagePreview();
  const rh = usePagePreview(() => new RhwpPreview());
  const inflight = useRef(new Set<number>());
  /** 쪽 그림을 놓을 때마다 올린다 — 그 전에 보낸 엔진 렌더 결과는 버린다 */
  const gen = useRef(0);
  // 읽어 보기만 하는 일: 문서를 닫으면 끊는다
  const text = useTask<string>({ stopOnUnmount: true });
  const ocr = useTask<string>({ stopOnUnmount: true });
  const pw = doc.password ? { password: doc.password } : {};

  /** 지금 보이는 쪽 (가까운 순) — 들고 있는 쪽 그림이 상한을 넘으면 여기서 먼 쪽부터 버린다 */
  const wanted = useRef<number[]>([]);
  /** 쪽 그림을 받는 펌프 하나 (그 펌프를 시작한 gen). 부를 때마다 따로 돌던 때는 스크롤로 지나친 범위를 차례로 다 그린 뒤에야 멈춘 자리의 쪽을 그렸다 */
  const pumping = useRef<number | null>(null);
  const need = useCallback(async (nums: number[]) => {
    wanted.current = nums;
    const g = gen.current;
    // 돌던 펌프가 다음 4쪽을 고를 때 이 목록을 본다
    if (pumping.current === g) return;
    pumping.current = g;
    const maxWidth = Math.round(Math.min(1800, 900 * (window.devicePixelRatio || 1)));
    try {
      for (;;) {
        if (g !== gen.current) return;
        // 지금 보이는 쪽(가까운 순) 가운데 아직 받지 않은 것부터 4쪽씩
        const chunk = wanted.current.filter((n) => !inflight.current.has(n)).slice(0, 4);
        if (!chunk.length) return;
        chunk.forEach((n) => inflight.current.add(n));
        try {
          const r = await rpc("render_pages", { path: doc.path, pages: toRanges(chunk), max_width: maxWidth, ...pw });
          if (g !== gen.current) return;
          setPageCount(r.page_count);
          setPages((prev) => {
            const next = { ...prev };
            for (const p of r.pages) next[p.page] = p;
            // 버린 쪽은 다시 보이면 또 그려 달라고 한다
            for (const n of pagesToDrop(new Map(Object.values(next).map((p) => [p.page, p.data_url.length])), wanted.current)) { delete next[n]; inflight.current.delete(n); }
            return next;
          });
        } catch (e) {
          if (g !== gen.current) return;
          const msg = errorText(e);
          chunk.forEach((n) => inflight.current.delete(n));
          if (msg.startsWith("NO_LAYOUT")) { setMode("text"); return; }
          if (info.encrypted) { setPagesOff(true); setMode("text"); return; }
          setRenderError(msg);
          return;
        }
      }
    } finally {
      if (pumping.current === g) pumping.current = null;
    }
    // doc.password 는 문서마다 고정
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.path]);

  /** kordoc 이 못 그린 한글 문서는 rhwp 로, 그것도 안 되면 글 보기 */
  const toRhwp = useRef<() => void>(() => {});
  // 한글 문서는 kordoc 조판으로 열어 보고, 안 되면 rhwp 로. PDF·그림은 엔진 렌더. 살려 둘 문서에서 빠지면 쪽 그림과 엔진 미리보기를 놓는다
  useEffect(() => {
    if (!info.has_layout || !live) return;
    const release = () => {
      gen.current++;
      kp.close();
      rh.close();
      inflight.current.clear();
      setPages({});
      setEngine(null);
    };
    if (info.format !== "hwp" && info.format !== "hwpx") { setEngine("png"); return release; }
    let cancelled = false;
    const pw = doc.password ? { password: doc.password } : undefined;
    // 이 효과의 것만 부른다: 앞 효과(문서를 바꿨거나 StrictMode 두 번 돌기)의 늦은 실패가 지금 미리보기를 닫지 않게
    const fallback = () => {
      if (cancelled) return;
      kp.close();
      if (!rhwpWorth(info.format, info.page_count)) { setEngine(null); setMode("text"); return; }
      rh.open({ path: doc.path }, pw)
        .then((ok) => { if (!cancelled && ok) setEngine("rhwp"); })
        .catch(() => { if (!cancelled) { setEngine(null); if (info.encrypted) setPagesOff(true); setMode("text"); } });
    };
    toRhwp.current = fallback;
    kp.open({ path: doc.path }, pw)
      .then((ok) => { if (!cancelled && ok) setEngine("kordoc"); })
      .catch(() => fallback());
    return () => { cancelled = true; release(); };
    // 문서마다, 살려 둘 때마다 (암호는 문서마다 고정)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.path, live]);

  // 쪽 그리기가 도중에 실패하면 다음 길로 (kordoc → rhwp → 글 보기)
  useEffect(() => { if (kp.error && engine === "kordoc") toRhwp.current(); }, [kp.error, engine]);
  useEffect(() => { if (rh.error && engine === "rhwp") { setEngine(null); setMode("text"); } }, [rh.error, engine]);

  // 점검 지적으로 갈 때 그 쪽의 글을 밝게 칠한다 (한글 쪽 그림만. PDF·그림은 쪽으로만 간다)
  useEffect(() => {
    const pv = engine === "kordoc" ? kp : engine === "rhwp" ? rh : null;
    if (pv && scrollTo) pv.mark(scrollTo.page, scrollTo.mark ?? null);
    // 이동 요청(nonce)마다, 그릴 엔진이 정해진 뒤에
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTo?.nonce, engine]);

  // 미리보기가 센 쪽수(그린 조판)를 문서 정보에 맞춘다 (쪽수 정본 하나)
  const shownPages = engine === "kordoc" ? kp.pageCount : engine === "rhwp" ? rh.pageCount : engine === "png" && Object.keys(pages).length ? pageCount : 0;
  useEffect(() => {
    if (shownPages > 0) onPageCount(shownPages);
    // 센 값이 바뀔 때만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownPages]);

  // 큰 문서(수만 줄 엑셀)는 글을 뽑는 데 수십 초: 쪽 진행을 보이고 멈추면 엔진 일도 끊는다
  const readText = () => void text.run(({ signal, onProgress }) => rpc("convert", { path: doc.path, format: "md", save: false, ...pw }, { signal, onProgress }).then((r) => r.content));
  // 글 보기는 처음 고를 때 한 번 읽는다 (실패하면 오류 줄의 다시 읽기로)
  useEffect(() => {
    if (mode !== "text" || text.result != null || text.busy || text.error || ocr.result) return;
    readText();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, doc.path]);

  const runOcr = () => void ocr.run(async ({ signal, onProgress }) => {
    // 읽어 보기만 한다(파일로 저장하지 않는다). 엔진은 실패를 던지지 않고 success: false 로 준다 → 오류로 보인다
    const r = await rpc("ocr", { input_path: doc.path, save: false }, { signal, onProgress });
    if (!r.success) throw new Error(r.error || "글자를 읽지 못했습니다. 그림이 흐리거나 글자가 너무 작을 수 있습니다.");
    setMode("text");
    return r.markdown;
  });

  const zoomStep = (dir: 1 | -1) => {
    const cur = zoom === "fit" ? 1 : zoom;
    const idx = ZOOMS.findIndex((z) => z >= cur);
    const next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (idx < 0 ? ZOOMS.length - 1 : idx) + dir))];
    setZoom(next);
  };

  // 읽은 글이 비면 원래 뽑은 글을 그대로 둔다
  const markdown = ocr.result || text.result;

  return (
    <section className="kd-viewer" aria-label="문서 미리보기">
      {doc.copyOf && <CopyBanner copyOf={doc.copyOf} />}
      <div className="kd-toolbar">
        <Seg label="보기 방식" value={mode} onChange={setMode}
          options={[{ value: "pages", label: "쪽 보기", disabled: !info.has_layout || pagesOff }, { value: "text", label: "글 보기" }]} />
        {mode === "pages" && (
          <>
            <span className="kd-small kd-muted kd-num" aria-live="polite">{current} / {engine === "kordoc" ? kp.pageCount : engine === "rhwp" ? rh.pageCount : pageCount}쪽</span>
            <span className="kd-toolbar-gap" />
            <button type="button" className="kd-icon-btn" onClick={() => zoomStep(-1)} aria-label="작게 보기" data-tip="작게 보기"><Minus size={15} /></button>
            {/* 배율 글자를 누르면 쪽 폭에 맞춘다 (창 키우기 그림 단추는 무엇을 하는지 알기 어려웠다) */}
            <button type="button" className="kd-small kd-num kd-zoom kd-zoom-btn" aria-pressed={zoom === "fit"} onClick={() => setZoom("fit")} data-tip="쪽 폭에 맞추기">{zoom === "fit" ? "폭 맞춤" : `${Math.round(zoom * 100)}%`}</button>
            <button type="button" className="kd-icon-btn" onClick={() => zoomStep(1)} aria-label="크게 보기" data-tip="크게 보기"><Plus size={15} /></button>
          </>
        )}
        {mode === "text" && <span className="kd-toolbar-gap" />}
      </div>

      {info.needs_ocr && !ocr.result && (
        <div className="px-4 pt-3">
          {ocr.busy ? <Working label="스캔한 쪽의 글자를 읽는 중" progress={ocr.progress} onCancel={ocr.cancel} /> : (
            <Note tone="info">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>스캔한 쪽이 있습니다. 글자를 고르거나 찾으려면 글자 읽기(OCR)를 돌리세요.</span>
                <Button size="sm" variant="secondary" onClick={runOcr}><ScanText size={13} /> 글자 읽기</Button>
              </div>
            </Note>
          )}
          <ErrorLine message={ocr.error} />
        </div>
      )}

      {mode === "pages" ? (
        renderError ? <div className="p-6"><Note tone="err">쪽 그림을 그리지 못했습니다: {renderError} 위의 글 보기로 내용을 확인하세요.</Note></div> : (
          engine === "kordoc"
            ? <PageStack pageCount={kp.pageCount} sizes={kp.sizes} pages={kp.pages} onNeed={kp.need} zoom={zoom} scrollTo={scrollTo} onCurrent={setCurrent} />
            : engine === "rhwp"
            ? <PageStack pageCount={rh.pageCount} sizes={rh.sizes} pages={rh.pages} onNeed={rh.need} zoom={zoom} scrollTo={scrollTo} onCurrent={setCurrent} />
            // 쪽 이동 요청은 그릴 엔진이 정해진 뒤에 넘긴다 (정해지기 전의 임시 쪽 배치에서 써 버리면 목표 쪽에 못 간다)
            : <PageStack pageCount={pageCount} pages={pages} onNeed={engine === "png" ? need : undefined} zoom={zoom} scrollTo={engine === "png" ? scrollTo : null} onCurrent={setCurrent} />
        )
      ) : (
        <div className="kd-textview">
          {pagesOff && <Note tone="info">암호가 걸린 문서라 쪽 모양은 아직 볼 수 없습니다. 글 보기로 내용을 확인하세요.</Note>}
          {text.busy && <Working label="글을 뽑는 중" progress={text.progress} onCancel={text.cancel} />}
          <ErrorLine message={text.error} />
          {text.error && <div><Button variant="secondary" size="sm" onClick={readText}>다시 읽기</Button></div>}
          {/* 글자 수는 정보 탭 하나로 (여기서는 세지 않는다). 글 파일(.txt·.csv)은 마크다운으로 해석하지 않고 그대로 */}
          {markdown != null && (markdown.trim() ? <MarkdownViewer markdown={markdown} fillHeight plain={!ocr.result && (info.format === "txt" || info.format === "csv")} /> : <Empty title="뽑을 글이 없습니다">
            {/* 안내만 있고 누를 곳이 없었다(글자 읽기 단추는 스캔 쪽이 있다고 본 문서에만 나옴) */}
            {info.format === "pdf" || info.format === "image"
              ? <>그림만 있는 문서라면 글자 읽기(OCR)를 돌려 보세요. <Button size="sm" variant="secondary" onClick={runOcr} disabled={ocr.busy}><ScanText size={13} /> 글자 읽기</Button></>
              : "문서에 글이 없습니다. 그림 속 글은 PDF로 저장한 뒤 글자 읽기(OCR)로 읽을 수 있습니다."}
          </Empty>)}
        </div>
      )}
    </section>
  );
}

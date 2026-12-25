/**
 * 문서와 대화 기록 — 질문·답을 괘선으로 나누고, 답 속 [n] 은 근거로 가는 단추.
 * 인용 검증: 근거 원문에 없는 숫자가 있으면(verified false) "숫자 확인 필요"로, 근거 번호 없이 숫자를 쓴 문장도 따로 알린다.
 */

import { Fragment, memo, useCallback, useEffect, useRef } from "react";
import { AlertTriangle, FileText, Loader2 } from "lucide-react";
import type { Citation } from "../../lib/contract";
import type { ChatItem } from "../../hooks/useChat";
import { baseName } from "../../lib/format";
import { Note } from "./Status";
import { markdownToPlain } from "../../../node-sidecar/src/core/converter/plain";

/** AI 답은 마크다운이다(## 제목·| 표 |·굵게·날짜 앞 역슬래시). 이 화면은 글 그대로 보이므로 꾸밈 표시를 걷는다 (표는 칸을 탭으로 이은 줄) */
const unescapeMd = (s: string) => (s.trim() ? markdownToPlain(s).replace(/\n+$/, "") : s);

function withCites(text: string, cites: Citation[] | undefined, onCite: (c: Citation) => void) {
  const ref = (n: string, key: string) => {
    const c = cites?.find((x) => x.n === Number(n));
    if (!c || !c.path) return <sup key={key} className="kd-cite-ref" data-bad="true" title="근거 조각이 없는 번호입니다">{n}</sup>;
    return (
      <button key={key} type="button" className="kd-cite-ref" data-bad={!c.verified || undefined} onClick={() => onCite(c)}
        title={`${baseName(c.path)}${c.page ? ` ${c.page}쪽` : ""} 열기${c.verified ? "" : " (숫자 확인 필요)"}`}>
        {n}
      </button>
    );
  };
  // 엔진은 여러 근거를 [1, 2] 로 묶어 준다 → 번호마다 단추
  return text.split(/(\[\d+(?:\s*,\s*\d+)*\])/g).map((part, i) => {
    if (!/^\[\d+(?:\s*,\s*\d+)*\]$/.test(part)) return <Fragment key={i}>{part}</Fragment>;
    return <Fragment key={i}>{part.slice(1, -1).split(",").map((n, k) => ref(n.trim(), `${i}-${k}`))}</Fragment>;
  });
}

/** 질문·답 한 차례. 답을 받는 동안 바뀌는 것은 마지막 답뿐이라 지난 차례는 다시 그리지 않는다
 *  (글자 조각마다 지난 답을 모두 마크다운 변환해 지난 답 20개면 조각마다 4ms 가까이 들었다) */
const Turn = memo(function Turn({ it, onCite }: { it: ChatItem; onCite: (c: Citation) => void }) {
  return (
    <div className="kd-turn" data-role={it.role}>
      <div className="kd-turn-label">{it.role === "user" ? "질문" : "답"}</div>
      <div className="min-w-0 flex-1">
        <div className="kd-turn-text kd-pre">
          {it.role === "assistant" ? withCites(unescapeMd(it.content), it.citations, onCite) : it.content}
          {it.pending && !it.content && <span className="kd-status"><Loader2 size={13} className="kd-spin" /> 문서를 읽는 중</span>}
        </div>
        {it.error && <div className="mt-2"><Note tone={it.error === "답을 멈췄습니다" ? "info" : "err"}>{it.error}</Note></div>}
        {!!it.redacted && <p className="kd-small kd-muted mt-1.5">보내기 전에 개인정보 {it.redacted}건을 가렸습니다.</p>}
        {it.partial && <div className="mt-2"><Note tone="info">문서가 길어 질문과 가까운 부분만 읽고 답했습니다. 빠진 내용이 없는지 원문과 견주세요.</Note></div>}
        {it.unseen && <div className="mt-2"><Note tone="warn">{it.unseen}</Note></div>}
        {!!it.unsupported?.length && (
          <div className="mt-2">
            <Note tone="warn">
              <span className="block font-semibold">근거 번호 없이 숫자가 나온 문장이 있습니다. 원문에서 확인하세요.</span>
              <ul className="mt-1 flex flex-col gap-0.5">{it.unsupported.map((s, k) => <li key={k} className="kd-small">{s}</li>)}</ul>
            </Note>
          </div>
        )}
        {!!it.citations?.length && (
          <div className="kd-cites">
            {it.citations.map((c) => {
              const body = (
                <>
                  <span className="kd-cite-n" data-bad={!c.verified || undefined}>{c.n}</span>
                  {c.verified ? <FileText size={13} /> : <AlertTriangle size={13} className="kd-cite-warn" />}
                  <span className="min-w-0">
                    <span className="block font-semibold">{c.path ? `${baseName(c.path)}${c.page ? ` · ${c.page}쪽` : ""}` : "근거 조각 없음"}</span>
                    {!c.verified && (
                      <span className="block kd-cite-mismatch">숫자 확인 필요{c.mismatch?.length ? `: 근거에 없는 ${c.mismatch.join(", ")}` : ""}</span>
                    )}
                    {c.excerpt && <span className="block kd-row-desc">{c.heading ? `${c.heading}: ` : ""}{c.excerpt}</span>}
                  </span>
                </>
              );
              return c.path
                ? <button key={c.n} type="button" className="kd-cite" onClick={() => onCite(c)}>{body}</button>
                : <div key={c.n} className="kd-cite" data-static="true">{body}</div>;
            })}
          </div>
        )}
      </div>
    </div>
  );
});

export function ChatThread({ items, onCite, empty }: { items: ChatItem[]; onCite: (c: Citation) => void; empty?: React.ReactNode }) {
  const endRef = useRef<HTMLDivElement>(null);
  const last = items[items.length - 1];
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [items.length, last?.content.length]);
  // 부른 쪽이 그릴 때마다 새 함수를 넘겨도 지난 차례를 다시 그리지 않게 고정한 함수로 넘긴다
  const citeRef = useRef(onCite);
  citeRef.current = onCite;
  const cite = useCallback((c: Citation) => citeRef.current(c), []);

  if (!items.length) return <>{empty}</>;
  return (
    <div className="kd-thread" aria-live="polite">
      {items.map((it, i) => <Turn key={i} it={it} onCite={cite} />)}
      <div ref={endRef} />
    </div>
  );
}

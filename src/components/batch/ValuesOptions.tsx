/** 바뀐 값 맞추기 — 옛 값과 새 값 적기, 넣은 문서에서 함께 나오는 값 고르기 */

import { useEffect, useRef } from "react";
import { ArrowRight, Plus, Search, X } from "lucide-react";
import type { RpcResult } from "../../lib/contract";
import { rpc } from "../../lib/rpc";
import { num } from "../../lib/format";
import { useTask } from "../../hooks/useTask";
import { changeProblem, readValue, showValue } from "../../../node-sidecar/src/core/values/notation";
import { Button } from "../ui/Button";
import { ErrorLine, Working } from "../common/Status";

export interface ValueChange { from: string; to: string }
/** 둘 다 비운 줄은 없는 줄이다 */
export const filledChanges = (list: ValueChange[]): ValueChange[] => list.map((c) => ({ from: c.from.trim(), to: c.to.trim() })).filter((c) => c.from || c.to);
/** 시작을 못 하는 이유 (없으면 빈 글) */
export function changesIssue(list: ValueChange[]): string {
  const filled = filledChanges(list);
  if (!filled.length) return "바뀐 값을 적으세요.";
  return filled.map((c) => changeProblem(c.from, c.to)).find(Boolean) ?? "";
}

const KIND = { date: "날짜", time: "시각", money: "금액", text: "낱말" };
const MAX = 20;

/** 어떻게 읽었는지 한 줄 ("3/13" 을 날짜로 읽었는지 적는 자리에서 안다) */
function Reading({ c }: { c: ValueChange }) {
  if (!c.from.trim() && !c.to.trim()) return null;
  const [a, b] = [readValue(c.from), readValue(c.to)];
  const problem = c.from.trim() && c.to.trim() ? changeProblem(c.from, c.to) : "";
  if (problem) return <p className="kd-small kd-values-read" data-tone="warn" role="status">{problem}</p>;
  if (!a) return null;
  const to = b?.kind === "date" && a.kind === "date" && !b.y && a.y ? { ...b, y: a.y } : b;
  const text = a.kind === "text"
    ? "낱말: 띄어쓰기가 달라도 찾습니다"
    : `${KIND[a.kind]}: ${showValue(a)}${to ? ` → ${showValue(to)}` : ""}. 문서마다 적힌 모양대로 바꿉니다`;
  return <p className="kd-small kd-muted kd-values-read" role="status">{text}</p>;
}

export function ValuesOptions({ changes, onChange, paths }: { changes: ValueChange[]; onChange: (c: ValueChange[]) => void; paths: string[] }) {
  const scan = useTask<RpcResult<"values_scan">>({ stopOnUnmount: true, name: "문서에서 값 찾기" });
  const box = useRef<HTMLDivElement>(null);
  const { reset } = scan;
  // 파일이 바뀌면 앞 파일에서 찾은 값은 지운다
  useEffect(() => reset(), [paths, reset]);
  const set = (i: number, p: Partial<ValueChange>) => onChange(changes.map((c, k) => (k === i ? { ...c, ...p } : c)));
  const focus = (i: number, name: "from" | "to") => requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-row="${i}"] [data-side="${name}"]`)?.focus());
  const pick = (value: string) => {
    const empty = changes.findIndex((c) => !c.from.trim());
    if (empty < 0 && changes.length >= MAX) return;
    const at = empty < 0 ? changes.length : empty;
    onChange(empty < 0 ? [...changes, { from: value, to: "" }] : changes.map((c, k) => (k === at ? { ...c, from: value } : c)));
    focus(at, "to");
  };
  const found = scan.result?.values ?? [];

  return (
    <div ref={box} className="flex flex-col gap-3.5">
      <fieldset className="kd-values">
        <legend className="kd-label">바뀐 값</legend>
        {changes.map((c, i) => (
          <div key={i} className="kd-values-item" data-row={i}>
            <div className="kd-values-row">
              <input className="kd-input" data-side="from" value={c.from} onChange={(e) => set(i, { from: e.target.value })} placeholder="옛 값  예: 2027. 3. 13." aria-label={`옛 값 ${i + 1}`} autoComplete="off" spellCheck={false} />
              <ArrowRight size={16} className="kd-muted flex-none" aria-hidden="true" />
              <input className="kd-input" data-side="to" value={c.to} onChange={(e) => set(i, { to: e.target.value })} placeholder="새 값  예: 2027. 3. 20." aria-label={`새 값 ${i + 1}`} autoComplete="off" spellCheck={false} data-run-on-enter />
              <button type="button" className="kd-icon-btn" aria-label={`바뀐 값 ${i + 1} 빼기`} disabled={changes.length < 2 && !c.from && !c.to}
                onClick={() => { onChange(changes.length < 2 ? [{ from: "", to: "" }] : changes.filter((_, k) => k !== i)); focus(Math.max(0, Math.min(i, changes.length - 2)), "from"); }}><X size={14} /></button>
            </div>
            <Reading c={c} />
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" disabled={changes.length >= MAX} onClick={() => { onChange([...changes, { from: "", to: "" }]); focus(changes.length, "from"); }}><Plus size={13} /> 값 하나 더</Button>
          <Button variant="secondary" size="sm" disabled={!paths.length || scan.busy} data-tip="넣은 문서에 함께 나오는 날짜·시각·금액을 찾아 보여 줍니다. 누르면 옛 값 칸에 들어갑니다"
            onClick={() => void scan.run(({ signal, onProgress }) => rpc("values_scan", { paths }, { signal, onProgress }))}><Search size={13} /> 문서에서 고르기</Button>
        </div>
      </fieldset>
      {scan.busy && <Working label="문서에서 값을 찾는 중" progress={scan.progress} onCancel={scan.cancel} />}
      <ErrorLine message={scan.error} />
      {scan.result && (
        <div role="status">
          <p className="kd-small kd-muted">
            {found.length ? (paths.length > 1 ? "여러 문서에 함께 나오는 값입니다. 바뀐 값을 누르세요." : "문서에 나오는 값입니다. 바뀐 값을 누르세요.") : paths.length > 1 ? "둘 이상의 문서에 함께 나오는 날짜·시각·금액이 없습니다. 바뀐 값을 직접 적으세요." : "문서에서 날짜·시각·금액을 찾지 못했습니다. 바뀐 값을 직접 적으세요."}
            {scan.result.failed > 0 && ` 읽지 못한 문서 ${num(scan.result.failed)}개는 뺐습니다.`}
          </p>
          {found.length > 0 && (
            <ul className="kd-values-found" aria-label="문서에 나오는 값">
              {found.map((v) => (
                <li key={`${v.kind}${v.value}`}>
                  <button type="button" className="kd-chip kd-chip-lg" aria-pressed={changes.some((c) => c.from.trim() === v.value)} onClick={() => pick(v.value)}>
                    {v.value} <span className="kd-muted kd-num">{paths.length > 1 ? `문서 ${num(v.docs)}개` : `${num(v.count)}곳`}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <p className="kd-small kd-muted">날짜를 바꾸면 괄호 안 요일도, 금액을 바꾸면 한글로 적은 금액도 같이 바꿉니다. 한글 문서(HWP·HWPX)와 글 파일(TXT·CSV·MD)을 고치고, PDF·워드·엑셀은 옛 값이 있는 곳만 알려 줍니다.</p>
    </div>
  );
}

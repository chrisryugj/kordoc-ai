/** 바뀐 값 맞추기 결과 — 만들기 전: 바뀔 곳을 문서마다 보이고 뺄 곳을 고른다. 만든 뒤: 고친 사본과 확인할 것 */

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import type { ValueDoc } from "../../lib/contract";
import { useApp } from "../../state/app";
import { baseName, num } from "../../lib/format";
import { Button } from "../ui/Button";
import { Note } from "../common/Status";
import type { Outcome } from "./runners";

export type ValuesOutcome = Extract<Outcome, { kind: "values" }>;
/** 뺀 자리의 이름: 문서째 빼면 경로, 한 곳이면 경로와 차례 */
export const spotKey = (path: string, at: number) => `${path}\u0000${at}`;
/** 그 문서에서 바꿀 곳 수 */
export const leftIn = (d: ValueDoc, skips: ReadonlySet<string>) => (skips.has(d.path) ? 0 : d.found - d.hits.filter((h) => skips.has(spotKey(d.path, h.at))).length);

const HITS = 6;
const DOCS = 50;

function DocHits({ d, made, skips, onSkip }: { d: ValueDoc; made: boolean; skips: ReadonlySet<string>; onSkip: (key: string, skip: boolean) => void }) {
  const { openDocs } = useApp();
  const [all, setAll] = useState(false);
  const off = skips.has(d.path);
  const shown = all ? d.hits : d.hits.slice(0, HITS);
  const name = baseName(d.path);
  return (
    <section className="kd-inset p-3" aria-label={name}>
      <div className="kd-values-doc">
        {made || !d.found ? <h3 className="kd-row-title">{name}</h3> : (
          <label className="kd-check">
            <input type="checkbox" checked={!off && leftIn(d, skips) > 0} onChange={(e) => {
              onSkip(d.path, !e.target.checked);
              if (e.target.checked) d.hits.forEach((h) => onSkip(spotKey(d.path, h.at), false));
            }} />
            <span className="kd-row-title">{name}</span>
          </label>
        )}
        <span className="kd-small kd-muted kd-num">{made ? (d.replaced ? `${num(d.replaced)}곳 고침` : "고친 곳 없음") : d.found ? `${num(leftIn(d, skips))}곳` : ""}</span>
        <Button variant="secondary" size="sm" onClick={() => openDocs([d.output_path ?? d.path])}><ExternalLink size={12} /> {d.output_path ? "사본 열기" : "열기"}</Button>
      </div>
      {d.warnings?.map((w) => <Note key={w} tone="warn">{w}</Note>)}
      {!made && shown.length > 0 && (
        <ul className="kd-values-hits">
          {shown.map((h) => {
            const key = spotKey(d.path, h.at);
            return (
              <li key={h.at}>
                <label className="kd-check">
                  <input type="checkbox" checked={!off && !skips.has(key)} disabled={off} onChange={(e) => onSkip(key, !e.target.checked)} />
                  <span className="kd-text">
                    {h.left} <del>{h.before}</del> <ins className="kd-mark">{h.after}</ins> {h.right}
                    {h.note && <span className="kd-row-desc block">{h.note}</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {!made && !all && d.hits.length > HITS && <button type="button" className="kd-link kd-small kd-hit32" onClick={() => setAll(true)}>나머지 {num(d.hits.length - HITS)}곳 보기</button>}
      {!made && d.found > d.hits.length && (all || d.hits.length <= HITS) && <p className="kd-small kd-muted">여기 보이지 않는 {num(d.found - d.hits.length)}곳도 바꿉니다.</p>}
      {d.manual.length > 0 && (
        <div className="mt-1">
          <p className="kd-small">직접 고칠 곳 {num(d.manual.length)}곳. {d.manual[0].reason}.</p>
          <ul className="kd-values-manual kd-small kd-muted">
            {d.manual.slice(0, all ? undefined : 3).map((m, i) => <li key={i}>{m.text}</li>)}
          </ul>
          {!all && d.manual.length > 3 && <button type="button" className="kd-link kd-small kd-hit32" onClick={() => setAll(true)}>나머지 {num(d.manual.length - 3)}곳 보기</button>}
        </div>
      )}
    </section>
  );
}

export function ValuesResult({ outcome, skips, onSkip }: { outcome: ValuesOutcome; skips: ReadonlySet<string>; onSkip: (key: string, skip: boolean) => void }) {
  const [limit, setLimit] = useState(DOCS);
  const docs = outcome.results.filter((d) => d.ok && (d.found || d.manual.length));
  return (
    <div className="flex flex-col gap-3">
      <Note tone={outcome.warn ? "warn" : docs.length ? "ok" : "info"}>{outcome.message}</Note>
      {docs.slice(0, limit).map((d) => <DocHits key={d.path} d={d} made={!!outcome.made} skips={skips} onSkip={onSkip} />)}
      {docs.length > limit && <div><Button variant="secondary" size="sm" onClick={() => setLimit((n) => n + DOCS)}>문서 {num(Math.min(DOCS, docs.length - limit))}개 더 보기</Button></div>}
    </div>
  );
}

/** 검토: 결재 전 한 번에 점검. 엔진의 빠른 검사(표기법·날짜와 요일·표 합계·끝. 표시·빈칸·개인정보·쪽 나눔)를 먼저 보이고,
 *  K팀장(AI)·법령 근거는 뒤에서 이어 붙인다. 고칠 수 있는 것(표기·쪽 나눔)은 서식 그대로 사본으로 고치고 그 사본을 다시 점검한다. */

import { Check as CheckIcon, ChevronRight, ClipboardCheck, Ruler, Sparkles, Wand2 } from "lucide-react";
import type { ToolProps } from "../ToolPanel";
import { takeAutoRun } from "../auto-run";
import type { LintFinding, ReviewIssue, RpcResult } from "../../../lib/contract";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../../../state/app";
import { rpc } from "../../../lib/rpc";
import { useTask } from "../../../hooks/useTask";
import { Button } from "../../ui/Button";
import { ErrorLine, Note, SavedFile, StatusLine, Working } from "../../common/Status";
import { AiWhere } from "../../common/AiGate";
import { Check } from "../../common/Field";
import { baseName, isHangul } from "../../../lib/format";
import { LawResults, lawReason, type LawCitation } from "./LawResults";
import { precheckTask, sentPoints, shownFix } from "../../../lib/hwp-agent/precheck-task";

const SEV: Record<string, { label: string; tone: string }> = {
  error: { label: "고칠 것", tone: "err" },
  warning: { label: "살필 것", tone: "warn" },
  info: { label: "참고", tone: "info" },
};
const ORDER = { error: 0, warning: 1, info: 2 } as const;

/** 지적 한 건의 몸 — 갈래·쪽·설명·걸린 곳(낱말 단위)·바르게 고친 모양. 규칙 코드는 보이지 않는다 */
type Shown = Pick<LintFinding, "severity" | "message"> & Partial<Pick<LintFinding, "rule" | "category" | "page" | "context" | "excerpt" | "fix" | "suggestion">>;

export function FindingBody({ f }: { f: Shown }) {
  // 고칠 값은 표기를 푼 글로 보인다(문서 글 그대로면 "2026. 6. 11.\~6. 15." 처럼 역슬래시가 보였다). 문서에 넣는 값은 fix.from·to 그대로
  const fix = f.fix && shownFix(f.fix);
  const context = f.context ?? (f.excerpt && f.excerpt !== fix?.from ? f.excerpt : undefined);
  return (
    <>
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="kd-badge" data-tone={SEV[f.severity].tone}>{SEV[f.severity].label}</span>
        <span className="kd-small font-semibold">{f.category ?? "표기"}</span>
        {f.page != null && <span className="kd-small kd-muted kd-num">{f.page}쪽</span>}
      </span>
      <span className="kd-text block mt-1">{f.message}</span>
      {context && <span className="kd-small kd-muted block mt-1 text-balance">{context}</span>}
      {fix ? (
        <span className="kd-small block mt-1 text-balance"><span className="kd-strike">{fix.from}</span> → 바르게: <b>{fix.to}</b></span>
      ) : f.suggestion && (
        <span className="kd-small block mt-1 text-balance">{/^예:/.test(f.suggestion) ? f.suggestion : <>바르게: <b>{f.suggestion}</b></>}</span>
      )}
    </>
  );
}

export function LintList({ findings, onPick, picked, onToggle }: {
  findings: LintFinding[]; onPick?: (f: LintFinding) => void;
  /** 고칠 거리(fix)가 있는 지적을 고르는 상자 (서식 그대로 고치기) */
  picked?: Set<number>; onToggle?: (i: number) => void;
}) {
  if (!findings.length) return <Note tone="ok">표기법에 걸린 곳이 없습니다.</Note>;
  return (
    <ul className="kd-findings">
      {findings.map((f, i) => {
        const body = <FindingBody f={f} />;
        return (
          <li key={i} className={picked && f.fix ? "flex items-start gap-2" : undefined}>
            {picked && f.fix && (
              <input type="checkbox" className="mt-3 flex-none" checked={picked.has(i)} onChange={() => onToggle?.(i)} aria-label={`${shownFix(f.fix).from}을(를) ${shownFix(f.fix).to}(으)로 고치기`} />
            )}
            {onPick ? <button type="button" className="kd-finding flex-1" onClick={() => onPick(f)}>{body}</button> : <div className="kd-finding flex-1">{body}</div>}
          </li>
        );
      })}
    </ul>
  );
}

export function IssueList({ issues }: { issues: ReviewIssue[] }) {
  if (!issues.length) return <Note tone="ok">논리·숫자·날짜에서 걸린 곳이 없습니다.</Note>;
  return (
    <ul className="kd-findings">
      {issues.map((it, i) => (
        <li key={i} className="kd-finding">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="kd-badge" data-tone={SEV[it.severity].tone}>{SEV[it.severity].label}</span>
            <span className="kd-small font-semibold">{it.category}</span>
            {it.location && <span className="kd-small kd-muted">{it.location}</span>}
          </span>
          <span className="kd-text block mt-1">{it.message}</span>
          {it.suggestion && <span className="kd-small block mt-1">고치기: {it.suggestion}</span>}
        </li>
      ))}
    </ul>
  );
}

export { LawResults } from "./LawResults";

// ── 결재 전 한 번에 점검 ──

type Item = Shown & {
  key: string;
  /** 쪽을 모를 때 쪽을 찾아볼 글 */
  find?: string;
};

/** K팀장 지적 → 목록 한 줄. location 은 "3쪽 표 2 합계 행 \"원문\"" 꼴 */
function issueItem(it: ReviewIssue, i: number): Item {
  const loc = it.location ?? "";
  const quoted = /"([^"]+)"/.exec(loc)?.[1];
  const where = loc.replace(/"[^"]*"/, "").replace(/[〔〕]/g, "").trim();
  const page = /(\d+)\s*쪽/.exec(where)?.[1];
  return {
    key: `ai-${i}`, severity: it.severity, category: `AI 검토 · ${it.category}`,
    message: where && !/^\d+\s*쪽$/.test(where) ? `${it.message} (${where.replace(/^\d+\s*쪽\s*/, "")})` : it.message,
    ...(quoted ? { context: quoted, find: quoted } : {}),
    ...(page ? { page: Number(page) } : {}),
    ...(it.suggestion ? { suggestion: it.suggestion } : {}),
  };
}

/** 법령 대조에서 살필 인용만 — 법령·조·항·호·목 없음, 이름 바뀜, 조문 내용과 안 맞음·확인 필요, 그 당시와 달라짐 */
function lawItems(c: LawCitation, i: number): Item[] {
  const out: Item[] = [];
  const at = { category: "법령 근거", context: c.sentence ?? c.text, find: c.text };
  if (c.status === "renamed" || c.status === "not_found" || c.status === "article_missing") {
    out.push({ key: `law-${i}`, severity: c.status === "renamed" ? "warning" : "error", message: lawReason(c) ?? "법령 인용을 확인하세요.", ...at });
  } else if (c.status === "ok" && c.match && c.match.verdict !== "match") {
    out.push({
      key: `law-${i}-m`, severity: c.match.verdict === "mismatch" ? "error" : "warning", ...at,
      message: `${c.text}: ${c.match.reason}`,
    });
  }
  if (c.changed_since) out.push({ key: `law-${i}-c`, severity: c.changed_since.kind === "deleted_since" && c.status !== "ok" ? "info" : "warning", ...at, message: `${c.text}: ${c.changed_since.reason}` });
  return out;
}

/** 법제처와 대조하지 못한 인용 수: 엔진이 센 unchecked(묻지 못함·조문을 받지 못함·자치법규·상한), 없으면(옛 엔진) 확인 못 함 인용 수 */
export function lawUncheckedCount(r: RpcResult<"law_check"> | null | undefined): number {
  if (!r) return 0;
  return typeof r.unchecked === "number" ? r.unchecked : r.citations.filter((c) => c.status === "unchecked").length;
}

/** 미리보기에서 밝게 칠할 글: 고칠 글 → 쪽을 찾은 글 → 걸린 곳 발췌 */
const markOf = (x: Item) => (x.fix ? shownFix(x.fix).from : undefined) ?? x.find ?? x.context ?? x.excerpt;

/** 설정의 기관 대표번호·팩스·내 이름 — 개인정보로 짚지 않고 가리지도 않는다 */
/** 설정의 기관 정보 가운데 개인정보 지적·가리기에서 남길 것: 대표번호·팩스·내 이름, 기관 전자우편·주소(기안문 결문마다 개인정보로 나왔다) */
export function keepFromSettings(org?: { phone?: string; fax?: string; person?: string; email?: string; address?: string } | null): string[] {
  return [org?.phone, org?.fax, org?.person, org?.email, org?.address].map((v) => v?.trim() ?? "").filter((v) => v.length >= 2);
}

export function ReviewTool({ doc, info, onGoPage, autoRun = 0 }: ToolProps & { onGoPage?: (page: number, mark?: string) => void; autoRun?: number }) {
  const { ai, openSettings, settings, openDocs, startCreate, toast } = useApp();
  const hangul = isHangul(info.format);
  const [munche, setMunche] = useState(false);
  /** 지금 점검한 문서 (고친 뒤엔 고친 사본) */
  const [target, setTarget] = useState(doc.path);
  // 문서를 닫으면 점검·K팀장·법령 확인을 끊는다 (결과를 볼 곳 없이 AI 사용량을 쓰지 않게)
  const pre = useTask<RpcResult<"precheck">>({ stopOnUnmount: true });
  const review = useTask<RpcResult<"ai_review">>({ stopOnUnmount: true });
  const law = useTask<RpcResult<"law_check">>({ stopOnUnmount: true });
  const fix = useTask<RpcResult<"lint_fix">>();
  const fit = useTask<RpcResult<"page_fit">>();
  const [found, setFound] = useState<Record<string, number>>({});
  /** 사용자가 확인했다고 표시한 지적 (할 일 목록처럼 남은 수를 센다). 점검을 새로 하면 비운다 */
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  const toggleSeen = (key: string) => setSeen((prev) => { const next = new Set(prev); if (!next.delete(key)) next.add(key); return next; });
  const run = useRef(0);
  const keep = keepFromSettings(settings?.org);

  const runAll = (path: string) => {
    const n = ++run.current;
    setTarget(path);
    setFound({});
    setSeen(new Set());
    review.reset();
    law.reset();
    // 빠른 검사 먼저, 다 보인 뒤 AI·법령을 뒤에서
    void pre.run(({ signal }) => rpc("precheck", { path, munche, keep }, { signal })).then((r) => {
      if (!r || n !== run.current) return;
      if (ai?.configured) void review.run(({ signal }) => rpc("ai_review", { path }, { signal }));
      void law.run(({ signal, onProgress }) => rpc("law_check", { path }, { signal, onProgress }));
    });
  };

  // 홈 "결재 올리기 전 점검"처럼 다른 화면에서 점검을 바로 시작하라고 왔으면
  useEffect(() => {
    if (!takeAutoRun(autoRun)) return;
    fix.reset();
    fit.reset();
    runAll(doc.path);
    // runAll 은 매번 새로 만들어지는 함수라 요청 번호(autoRun)에만 반응한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, doc.path]);

  const items = useMemo<Item[]>(() => {
    const list: Item[] = [
      ...(pre.result?.items ?? []).map((f, i) => ({ ...f, key: `e-${i}` })),
      ...(review.result?.issues ?? []).map(issueItem),
      ...(law.result?.citations ?? []).flatMap(lawItems),
    ];
    return list
      .map((x) => (x.page == null && x.find && found[x.find] ? { ...x, page: found[x.find] } : x))
      .map((x, i) => ({ x, i }))
      .sort((a, b) => ORDER[a.x.severity] - ORDER[b.x.severity] || a.i - b.i)
      .map(({ x }) => x);
  }, [pre.result, review.result, law.result, found]);

  // K팀장·법령 지적의 쪽은 엔진에 찾아 달라고 한다 (한글은 미리보기와 같은 조판으로)
  const askFor = items.filter((x) => x.page == null && x.find && !(x.find in found)).map((x) => x.find!);
  const askKey = askFor.join("\u0000");
  useEffect(() => {
    if (!askFor.length) return;
    const n = run.current;
    rpc("find_pages", { path: target, texts: askFor })
      .then((r) => { if (n === run.current) setFound((prev) => ({ ...prev, ...Object.fromEntries(askFor.map((t, i) => [t, r.pages[i] ?? 0])) })); })
      .catch(() => undefined);
    // askKey 가 바뀔 때만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey, target]);

  const seenCount = items.filter((x) => seen.has(x.key)).length;
  const counts = { error: 0, warning: 0, info: 0 };
  for (const x of items) counts[x.severity]++;
  // 같은 고치기는 한 번만 보내고 지적한 곳 수를 같이 보낸다: 엔진이 문서에서 찾은 수가 더 많으면 맞게 쓴 다른 곳까지 바뀌므로 건너뛴다
  const fixes = [...items.filter((x) => x.fix && x.key.startsWith("e-")).reduce((m, x) => {
    const k = `${x.fix!.from}\u0000${x.fix!.to}`;
    m.set(k, { from: x.fix!.from, to: x.fix!.to, count: (m.get(k)?.count ?? 0) + 1 });
    return m;
  }, new Map<string, { from: string; to: string; count: number }>()).values()];
  const canFix = hangul && fixes.length > 0;
  // 표기 지적을 한글 편집기에서 편집기 AI 가 찾아 고친다 (점검한 그 파일: 고친 사본이면 사본)
  const toAgent = sentPoints(items);
  const fixedCopy = target !== doc.path;
  /** 점검한 사본이 무엇인지 (사본 미리보기 위 띠) */
  const copyOf = (path: string) => ({ path: doc.path, what: fit.result?.output_path === path ? "쪽을 다듬은 사본" : "표기를 고친 사본", review: true });

  const jump = (x: Item) => {
    if (x.page == null) return;
    if (!fixedCopy && onGoPage) onGoPage(x.page, markOf(x));
    else openDocs([target], { page: x.page, mark: markOf(x), ...(fixedCopy ? { copyOf: copyOf(target) } : {}) });
  };
  const runFix = () => {
    const n = run.current;
    fit.reset();
    void fix.run(() => rpc("lint_fix", { path: target, fixes })).then((r) => {
      if (!r) return;
      // 고치는 사이 점검을 다시 시작했으면 그 점검을 사본 것으로 바꾸지 않는다 (원본을 다시 본 줄 아는데 사본 결과가 뜬다). 사본이 생긴 것은 알린다
      if (n !== run.current) { toast(`고친 사본을 저장했습니다: ${baseName(r.output_path)}. 그 사이 다시 시작한 점검은 원본을 봅니다.`, "info"); return; }
      runAll(r.output_path);
    });
  };

  // 쪽 다듬기: 넘친 한두 줄·쪽 끝 제목·쪽을 넘는 표의 제목 줄. 한 번 다듬은 뒤(사본이 생겼든 바꾼 곳이 없었든) 남은 지적은
  // 결과 안내로 알리고 단추는 다시 내지 않는다 (눌러도 같은 결과만 되풀이된다). 점검을 새로 시작하면 다시 낸다.
  // 엔진이 이번에 다 보지 못했다고 하면(more: 넘친 줄은 한 번에 5곳까지) 사본에서 다시 하게 단추를 낸다
  const pageFits = pre.result?.page_fit ?? 0;
  const canPageFit = hangul && pageFits > 0 && (!fit.result || !!fit.result.more);
  const runPageFit = () => {
    const n = run.current;
    fix.reset();
    void fit.run(({ signal }) => rpc("page_fit", { path: target }, { signal })).then((r) => {
      if (!r?.output_path) return;
      if (n !== run.current) { toast(`쪽을 다듬은 사본을 저장했습니다: ${baseName(r.output_path)}. 그 사이 다시 시작한 점검은 원본을 봅니다.`, "info"); return; }
      runAll(r.output_path);
    });
  };

  const done = !!pre.result && !pre.busy;
  /** K팀장·법령 확인이 아직 돈다 — 이때 "고칠 것 0" 을 녹색으로 내면 다 본 것처럼 읽힌다 */
  const more = review.busy || law.busy;
  /** 법제처와 대조하지 못한 인용 수 (엔진이 세어 준 수, 옛 엔진이면 확인 못 함 인용 수). 0 보다 크면 "고칠 것 0" 이어도 다 본 것이 아니다 */
  const lawUnchecked = lawUncheckedCount(law.result);
  /** 법령 확인을 끝내지 못했다 (실패·멈춤): 인용을 하나도 대조하지 못했다 */
  const lawMissed = !!law.error && !law.result;
  // K팀장·법령 확인이 끝난 뒤에 (도는 중에 누르면 목록과 곳 수가 그 뒤에 바뀐다)
  const canAgent = hangul && !!ai?.configured && toAgent.length > 0 && !more;
  return (
    <div className="flex flex-col gap-4">
      {/* 탭 맨 위의 주 행동. 무엇을 보는지는 말풍선으로 */}
      {pre.busy ? <Working label="빠른 검사를 하는 중" onCancel={pre.cancel} /> : (
        // 결과가 나오면 다음 할 일(자동으로 고치기·쪽 다듬기)이 주 단추다 — 다시 점검은 보조로
        <Button className="w-full" variant={done ? "secondary" : "primary"} onClick={() => { fix.reset(); fit.reset(); runAll(doc.path); }}
          data-tip={`표기법·날짜와 요일·표 합계·끝. 표시·빈칸 안내 글자·남은 개인정보·쪽 나눔·인쇄 상태를 봅니다.${ai?.configured ? " AI 검토(팀장 눈으로 읽기)와 법령 근거 확인도 이어서 합니다." : ""} 원본은 바꾸지 않습니다.`}>
          {/* 고친 사본을 점검한 뒤엔 이 단추가 원본을 다시 보고 사본 카드를 지운다 → 이름으로 알린다 */}
          <ClipboardCheck size={14} /> {done ? (fixedCopy ? "원본 다시 점검" : "다시 점검") : "결재 전 한 번에 점검"}
        </Button>
      )}
      {/* 점검은 K팀장(AI) 검토까지 이어서 하니, 문서가 어디로 가는지 단추 곁에 밝힌다 */}
      <AiWhere />
      <div className="kd-adv">
        <Check label="개조식 끝맺음(함·임)도 보기" desc="보고서·계획서일 때" checked={munche} onChange={setMunche} />
      </div>
      <ErrorLine message={pre.error} />

      {/* 고친 사본은 다시 점검이 끝나지 않았어도(멈춤·실패) 알린다: 안 보이면 사본이 생긴 줄 모른다 */}
      {fixedCopy && fix.result && !pre.busy && (
        <div className="flex flex-col gap-3" aria-live="polite">
          <SavedFile path={fix.result.output_path} label={`${fix.result.replaced}곳을 고친 사본을 저장${done ? "하고 다시 점검했습니다" : "했습니다"}`}
            view={{ label: "고친 사본 열어 보기", tip: "사본을 엽니다. 사본의 점검 결과는 이 탭에 그대로 있습니다", onClick: () => openDocs([fix.result!.output_path], { tool: "review", copyOf: copyOf(fix.result!.output_path) }) }}>
            {fix.result.skipped.length > 0 && (
              <p className="kd-small kd-muted kd-num">서식을 지키려고 {fix.result.skipped.length}곳은 고치지 않았습니다. 그 부분은 한글 편집기에서 고치세요.</p>
            )}
          </SavedFile>
        </div>
      )}
      {fit.result && !pre.busy && (
        <div className="flex flex-col gap-2" aria-live="polite" data-testid="page-fit-result">
          {fit.result.output_path ? (
            <>
              <SavedFile path={fit.result.output_path} label={`쪽을 다듬은 사본을 저장${done ? "하고 다시 점검했습니다" : "했습니다"} (${fit.result.pages_before}쪽 → ${fit.result.pages_after}쪽)`}
                view={{ label: "다듬은 사본 열어 보기", tip: "사본을 엽니다. 사본의 점검 결과는 이 탭에 그대로 있습니다", onClick: () => openDocs([fit.result!.output_path!], { tool: "review", copyOf: copyOf(fit.result!.output_path!) }) }}>
                <ul className="kd-small flex flex-col gap-1 text-balance">
                  {fit.result.changes.map((c, i) => <li key={i}>{c.message}{c.text && c.kind !== "spill" && <span className="kd-muted"> {c.text}</span>}</li>)}
                </ul>
              </SavedFile>
            </>
          ) : <Note>바꾼 곳이 없어 사본을 만들지 않았습니다.</Note>}
          {fit.result.notes.map((x) => <p key={x} className="kd-small kd-muted text-balance">{x}</p>)}
        </div>
      )}
      {done && (
        <div className="flex flex-col gap-3" aria-live="polite">
          {counts.error === 0 && more ? (
            <p className="kd-text font-semibold kd-num" role="status">빠른 검사: 고칠 것 0 · 살필 것 {counts.warning}. {ai?.configured ? "AI·법령" : "법령"} 확인이 끝나면 결과를 더합니다</p>
          ) : counts.error === 0 && (lawUnchecked > 0 || lawMissed) ? (
            // 확인하지 못한 대조가 있으면 초록 "다 됐다"로 보이지 않는다
            <Note tone="warn">
              <span className="block font-semibold kd-num">점검 결과: 고칠 것 0 · 법령 인용 {lawMissed ? "확인 못 함" : `${lawUnchecked}건 확인 못 함`}</span>
              <span className="block mt-0.5 kd-num">
                {lawMissed ? "법령 근거 확인을 끝내지 못해 인용한 법령을 현행 법령과 대조하지 못했습니다." : `인용한 법령 ${lawUnchecked}건은 법제처에서 확인하지 못했습니다. 아래 인용한 법령 자세히에서 확인 못 함 표시를 직접 보세요.`}
                {(counts.warning > 0 || counts.info > 0) && ` 살필 것 ${counts.warning} · 참고 ${counts.info}.`}
              </span>
            </Note>
          ) : counts.error === 0 ? (
            <Note tone="ok">
              <span className="block font-semibold">점검 결과: 고칠 것 0</span>
              {(counts.warning > 0 || counts.info > 0) && <span className="block mt-0.5 kd-num">살필 것 {counts.warning} · 참고 {counts.info}. 아래에서 한 번 더 확인하세요.</span>}
            </Note>
          ) : (
            <p className="kd-text font-semibold kd-num" role="status">점검 결과: 고칠 것 {counts.error} · 살필 것 {counts.warning} · 참고 {counts.info}</p>
          )}

          {canFix && (
            <div className="kd-inset flex flex-col gap-2 p-3">
              <p className="kd-small text-pretty kd-num">자동으로 고칠 수 있는 곳 {fixes.reduce((n, f) => n + f.count, 0)}곳</p>
              {fix.busy ? <Working label="고치는 중" /> : (
                <div><Button onClick={runFix} data-tip="서식 그대로 고친 사본을 만들고 그 사본을 다시 점검합니다. 원본은 그대로 둡니다."><Wand2 size={14} /> {fixes.reduce((n, f) => n + f.count, 0)}곳 자동으로 고치기 (사본으로)</Button></div>
              )}
              <ErrorLine message={fix.error} />
            </div>
          )}

          {canPageFit && (
            <div className="kd-inset flex flex-col gap-2 p-3">
              <p className="kd-small text-pretty kd-num">쪽 나눔에서 손볼 곳 {pageFits}곳</p>
              {fit.busy ? <Working label="쪽을 다듬는 중" onCancel={fit.cancel} /> : (
                <div><Button variant={canFix ? "secondary" : "primary"} onClick={runPageFit} data-tip="넘친 한두 줄은 줄 간격을 조금 줄여 앞 쪽으로 당기고, 쪽 끝에 남은 제목은 다음 쪽 내용과 함께 두고, 쪽을 넘는 표는 제목 줄이 쪽마다 다시 나오게 합니다. 고친 사본을 만들고 원본은 그대로 둡니다."><Ruler size={14} /> 쪽 다듬기</Button></div>
              )}
              <ErrorLine message={fit.error} />
            </div>
          )}

          {canAgent && (
            <div className="kd-inset flex flex-col gap-2 p-3">
              <p className="kd-small text-pretty kd-num">표기 지적 {toAgent.length}곳은 AI가 편집기에서 고칩니다. 날짜·표 합계·개인정보·빈칸은 위 목록에서 직접 보세요.</p>
              <div><Button variant="secondary" onClick={() => startCreate({ path: target, agentTask: { text: precheckTask(items), label: `결재 전 점검의 표기 지적 ${toAgent.length}곳을 고쳐 주세요` } })}
                data-tip="이 파일을 한글 편집기로 엽니다. 바꾼 곳은 AI 대화 탭에서 한 번에 되돌릴 수 있고, 저장해야 파일에 들어갑니다."><Sparkles size={14} /> 편집기에서 AI로 고치기</Button></div>
            </div>
          )}

          <div className="flex flex-col gap-1">
            {!ai?.configured ? (
              <StatusLine tone="muted">
                AI 검토(팀장 눈으로 읽기)는 AI를 켜면 함께 합니다. <button type="button" className="kd-link" onClick={() => openSettings("set-ai")}>AI 켜기</button>
              </StatusLine>
            ) : review.busy ? <Working label="AI가 팀장 눈으로 논리·숫자·날짜를 읽는 중" onCancel={review.cancel} />
              : review.result ? <StatusLine tone="ok">AI 검토: {review.result.issues.length ? `${review.result.issues.length}건을 목록에 더했습니다` : "더 짚을 곳이 없습니다"}</StatusLine>
              : null}
            <ErrorLine message={review.error} />
            {law.busy ? <Working label="법령 인용을 찾는 중" progress={law.progress} onCancel={law.cancel} />
              : law.result ? (
                <StatusLine tone={law.result.checked && lawUnchecked === 0 ? "ok" : lawUnchecked > 0 ? "warn" : "muted"}>
                  법령 근거: {law.result.note ?? (lawUnchecked === 0 ? `인용 ${law.result.citations.length}건을 현행 법령과 대조했습니다` : "")}
                  {lawUnchecked > 0 && <span className="kd-num">{law.result.note ? " " : ""}{lawUnchecked >= law.result.citations.length ? `인용 ${law.result.citations.length}건 모두 확인 못 함` : `인용 ${law.result.citations.length}건 가운데 ${lawUnchecked}건 확인 못 함`}</span>}
                  {!law.result.checked && law.result.citations.length > 0 && !settings?.privacy.offline && !settings?.law?.oc && <> <button type="button" className="kd-link" onClick={() => openSettings("set-law")}>설정 열기</button></>}
                </StatusLine>
              ) : null}
            <ErrorLine message={law.error} />
          </div>

          {items.length > 0 && (
            <>
              {/* 할 일 목록: 하나씩 보고 확인함을 누르면 남은 수가 준다 */}
              <p className="kd-small kd-muted kd-num" aria-live="polite">
                {seenCount === items.length ? "모두 확인했습니다" : `확인할 것 ${items.length - seenCount}건 남음`}
                {seenCount > 0 && seenCount < items.length && ` · 확인함 ${seenCount}건`}
              </p>
              <ul className="kd-findings" aria-label="점검 결과 목록">
                {items.map((x) => {
                  const done = seen.has(x.key);
                  return (
                    <li key={x.key} className="kd-todo" data-done={done || undefined}>
                      <button type="button" className="kd-todo-check" aria-pressed={done} onClick={() => toggleSeen(x.key)}
                        aria-label={`${x.message} 확인함`} data-tip={done ? "확인함 표시 지우기" : "확인했으면 누르세요"}>
                        <CheckIcon size={13} aria-hidden="true" />
                      </button>
                      {x.page != null
                        ? <button type="button" className="kd-finding" onClick={() => jump(x)}><FindingBody f={x} /><span className="kd-finding-go kd-num">{x.page}쪽에서 보기 ›</span></button>
                        : <div className="kd-finding"><FindingBody f={x} /></div>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {law.result && law.result.citations.length > 0 && (
            <details className="kd-advanced" data-testid="law-detail">
              <summary><ChevronRight size={14} aria-hidden="true" /> 인용한 법령 {law.result.citations.length}건 자세히 (공문 문장과 법제처 원문)</summary>
              <div className="kd-advanced-body"><LawResults result={law.result} /></div>
            </details>
          )}
          {/* 본 것은 항목마다 낱개로 (줄이 항목 가운데서 끊겨 끝에 한두 글자만 남지 않게) */}
          <div className="kd-review-checked">
            <span className="kd-small kd-muted">본 것</span>
            <ul aria-label="본 것">
              {[...pre.result!.checked, ...(review.result ? ["AI 검토"] : []), ...(law.result?.checked && lawUnchecked === 0 ? ["법령 근거"] : [])].map((x) => <li key={x}>{x}</li>)}
            </ul>
          </div>
          {pre.result!.skipped.map((s) => <p key={s} className="kd-small kd-muted text-pretty">못 본 것: {s}</p>)}
          {lawUnchecked > 0 && <p className="kd-small kd-muted text-pretty kd-num">못 본 것: 법령 인용 {lawUnchecked}건 (법제처에서 확인하지 못함)</p>}
        </div>
      )}
    </div>
  );
}

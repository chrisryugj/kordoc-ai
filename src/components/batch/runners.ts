/** 서무 도구 — 할 일별 실행 (일괄 메서드가 있으면 한 번에, 없으면 파일마다 차례로) */

import type { BatchItemResult, FileEntry, RpcResult, ValueDoc } from "../../lib/contract";
import type { BatchTaskId } from "../../state/app";
import type { TaskCtx } from "../../hooks/useTask";
import { rpc, errorText, isAbort, type Progress } from "../../lib/rpc";
import { engineBack, EngineGone, engineGone } from "../../lib/engine-back";
import { baseName, dirName, joinPath, num, stem } from "../../lib/format";
import { joinTo, mergeOrgOn, type BatchOpts } from "./tasks";
import { filledChanges, type ValueChange } from "./ValuesOptions";
import { shrinkParams, shrinkSummary } from "../workbench/tools/ShrinkTool";

export interface RowState {
  status: "wait" | "run" | "ok" | "fail";
  output?: string;
  error?: string;
  note?: string;
  /** 됐지만 사람이 확인할 것이 남았다 (가리기의 남은 의심 곳) → 초록 완료가 아니라 경고로 보인다 */
  warn?: boolean;
}

export type Outcome =
  | { kind: "files"; message: string; dir?: string; warn?: boolean }
  | { kind: "single"; message: string; path: string; folder?: boolean; notes?: string[] }
  | { kind: "extract"; message: string; path: string; columns: string[]; rows: Array<Record<string, string>> }
  | { kind: "search"; message: string; query: string; results: RpcResult<"search_files">["results"] }
  | { kind: "values"; message: string; warn?: boolean; results: ValueDoc[]; changes: ValueChange[]; /** 고친 사본을 만든 뒤 (아니면 바뀔 곳만 찾은 것) */ made?: boolean }
  | { kind: "gather"; message: string; result: RpcResult<"collect_gather"> }
  | { kind: "mailmerge"; message: string; result: RpcResult<"mail_merge"> }
  | { kind: "receipt"; message: string; result: RpcResult<"receipt_read">; outDir?: string };

export interface RunEnv extends TaskCtx {
  files: FileEntry[];
  opts: BatchOpts;
  setRow: (path: string, s: RowState) => void;
  /** 문서 수합: AI 연결 여부, 다시 만들 때 앞서 만든 엑셀 경로와 바꾸기 여부 */
  gather?: { ai: boolean; previous?: string; overwrite?: boolean };
  /** 정보공개 공개본: 가리지 않고 남길 것 (설정의 대표번호·팩스·담당자) */
  keep?: string[];
  /** 설정의 저장 폴더 (없으면 첫 파일 옆) */
  defaultDir?: string;
  /** 바뀐 값 맞추기: 바뀔 곳을 본 뒤 고친 사본 만들기 (없으면 바뀔 곳만 찾는다) */
  values?: { changes: ValueChange[]; except: Array<{ path: string; at: number; before: string }> };
  /** 영수증: 적요를 AI 로 (이 PC·기관 AI 서버일 때만. 외부 AI 는 결과 화면에서 누를 때) */
  receiptAi?: boolean;
}

/** PDF 를 쪽마다·몇 쪽씩 나눠 <이름>_나누기 폴더에 */
async function splitPdf(env: RunEnv, f: FileEntry) {
  const { opts, signal } = env;
  const src = await rpc("pdf_open", { path: f.path }, { signal });
  const size = opts.pdfSplit === "each" ? 1 : Math.max(1, Math.floor(opts.pdfEvery));
  const groups: number[][] = [];
  for (let p = 1; p <= src.page_count; p += size) groups.push(Array.from({ length: Math.min(size, src.page_count - p + 1) }, (_, i) => p + i));
  if (groups.length < 2) return { empty: true, note: `${num(src.page_count)}쪽이라 나눌 것 없음` };
  const digits = Math.max(2, String(groups.length).length);
  // 이름과 폴더만 준다: 엔진이 "<이름>_나누기" 새 폴더를 만들고 있으면 "(2)" 폴더로 (우클릭 나누기와 같다).
  // 조각마다 경로를 직접 주면 다시 나눌 때 앞 조각과 "_01 (2)" 가 한 폴더에 섞였다
  const r = await rpc("pdf_compose", {
    source: f.path,
    output_dir: opts.outDir || env.defaultDir || dirName(f.path),
    outputs: groups.map((g, i) => ({ name: `${stem(f.name)}_${String(i + 1).padStart(digits, "0")}`, pages: g.map((page) => ({ path: src.source, page, sha256: src.sha256 })) })),
  }, { signal });
  // 다른 방식으로 그린·다시 짠 원본(src.notice), 쪽 그림으로 나눈 보안 PDF, 책갈피·전자서명을 잃은 것(outputs notice, 조각마다 같은 글) 은 "완료"에 묻히지 않게 경고 줄로
  const warns = [src.notice, r.secured.length ? "보안 설정이 걸렸거나 꺼 둔 레이어가 있거나 그대로 옮길 수 없는 내용이 든 PDF라 쪽을 그림으로 나눠 글자 찾기·복사가 되지 않습니다" : "", ...new Set(r.outputs.map((x) => x.notice))].filter((x): x is string => !!x);
  return { output: dirName(r.outputs[0].output_path), note: [`${r.outputs.length}개로 나눔`, ...warns].join(". "), ...(warns.length ? { warn: true } : {}) };
}

/** 엔진 알림 가운데 이 파일 것. 경로로 찾는다: "파일 이름: 알림" 글로 고르면 다른 폴더의 같은 이름 파일 둘의 줄에 같이 붙었다 */
const noteFor = (notes: Array<{ path: string; note: string }> | undefined, f: FileEntry) => notes?.filter((n) => n.path === f.path).map((n) => n.note).join(" ");

const outDirOf = (o: BatchOpts) => (o.outDir ? { output_dir: o.outDir } : {});

const batchRow = (r: BatchItemResult): RowState => {
  if (!r.ok) return { status: "fail", error: r.error };
  // 경고가 있으면 "완료"에 묻히지 않게 경고 줄로
  if (r.warnings?.length) return { status: "ok", output: r.output_path, note: r.warnings.join(" "), warn: true };
  return { status: "ok", output: r.output_path, note: r.note };
};

type RedactItem = RpcResult<"redact_batch">["results"][number];
const redactRow = (it: RedactItem): RowState => (it.ok
  ? { status: "ok", output: it.output_path, note: `${num(it.total ?? 0)}건 가림${it.residual ? `, 남은 의심 ${it.residual}곳 확인 필요` : ""}${it.notes?.length ? ` · ${it.notes.join(" ")}` : ""}`, ...(it.residual || it.notes?.length ? { warn: true } : {}) }
  : { status: "fail", error: it.error });

const valueRow = (made: boolean) => (d: ValueDoc): RowState => {
  if (!d.ok) return { status: "fail", error: d.error };
  const notes = [made ? (d.replaced ? `${num(d.replaced)}곳 고침` : "") : d.found ? `${num(d.found)}곳` : "", d.manual.length ? `직접 고칠 곳 ${num(d.manual.length)}곳` : "", ...(d.warnings ?? [])].filter(Boolean);
  return { status: d.output_path ? "ok" : "wait", output: d.output_path, note: notes.join(" · ") || "없음", ...(d.manual.length || d.warnings?.length ? { warn: true } : {}) };
};

/** 진행 비율이 줄지 않게 한다: 앞 알림보다 비율이 낮은 알림은 글(과 끝난 파일)만 받고 수는 앞 것을 둔다.
 *  문서 수합의 AI 뽑기가 제 문서 수로 0/n 부터 다시 내어 진행 막대가 99 → 0 → 100 으로 오갔다 (엔진도 고쳤지만 옛 엔진·다른 단계에도) */
export function rising(onProgress: (p: Progress) => void): (p: Progress) => void {
  let best: Progress | null = null;
  const ratio = (p: Progress) => (p.total > 0 ? p.current / p.total : 0);
  return (p) => {
    if (!best || ratio(p) >= ratio(best)) { best = p; onProgress(p); return; }
    onProgress({ ...p, current: best.current, total: best.total });
  };
}

/** 일괄 메서드가 한 파일을 끝낼 때마다 그 줄을 바로 채운다. 중간에 멈추면 응답이 오지 않으니, 이것이 없으면
 *  이미 만든 파일(이미 프린터로 간 문서)이 "대기"로 돌아가 어디까지 됐는지 모르고 같은 일을 또 하게 된다 */
function live<T extends { path: string }>(env: RunEnv, row: (item: T) => RowState) {
  return {
    signal: env.signal,
    onProgress: (p: Progress) => {
      // 멈춘 뒤에 오는 것은 엔진이 끝낸 파일 알림뿐이다: 줄만 채우고 진행 막대는 건드리지 않는다
      if (!env.signal.aborted) env.onProgress(p);
      const item = p.item as T | undefined;
      if (item && typeof item.path === "string") {
        const done = row(item);
        // 수합은 읽은 줄을 엑셀을 쓸 때까지 "하는 중"으로 둔다. 멈춘 뒤에 온 것이면 되돌릴 곳이 없어 그 줄만 계속 돌았다
        env.setRow(item.path, env.signal.aborted && done.status === "run" ? { status: "wait" } : done);
        // 엔진은 파일을 차례로 한다: 끝난 다음 파일만 "하는 중"으로 (모든 줄을 한꺼번에 돌리면 200개 중 199개가 몇 분 동안 "하는 중"이었다)
        const order = env.files.map((f) => f.path);
        const next = order[order.indexOf(item.path) + 1];
        if (next && !env.signal.aborted) env.setRow(next, { status: "run" });
      }
    },
  };
}

/** 파일마다 알려 오는 일의 시작: 첫 파일만 "하는 중" (다음 줄은 live 가 차례로) */
function startRows(env: RunEnv) {
  if (env.files[0]) env.setRow(env.files[0].path, { status: "run" });
}

function applyBatch(env: RunEnv, results: BatchItemResult[]) {
  for (const r of results) env.setRow(r.path, batchRow(r));
  const ok = results.filter((r) => r.ok).length;
  const check = results.filter((r) => r.ok && r.warnings?.length).length;
  return `${ok}개 완료${results.length - ok ? `, ${results.length - ok}개 실패` : ""}${check ? `. ${check}개는 확인할 것이 있습니다(목록의 경고 줄)` : ""}`;
}

/** 실패나 확인할 것이 섞였다: 결과 카드를 초록 완료로 보이지 않게 */
const batchWarn = (results: BatchItemResult[]) => results.some((r) => !r.ok || !!r.warnings?.length);

/** 그림 크기·용량: 이미 목표 크기 이하라 새 파일을 만들지 않은 그림(결과 파일 없음)은 "그대로 둠"으로 따로 센다.
 *  전에는 모두 그대로여도 "N개 완료"와 원본 폴더를 저장 위치로 보였다. 저장 위치는 실제로 쓴 파일이 있을 때만 */
const imageRow = (r: BatchItemResult): RowState => (r.ok && !r.output_path && !r.warnings?.length ? { status: "wait", note: r.note } : batchRow(r));

function imageOutcome(env: RunEnv, results: BatchItemResult[], dir: string, shrink: boolean): Extract<Outcome, { kind: "files" }> {
  for (const r of results) env.setRow(r.path, imageRow(r));
  const made = results.filter((r) => r.ok && r.output_path).length;
  const kept = results.filter((r) => r.ok && !r.output_path).length;
  const fail = results.length - made - kept;
  const why = shrink ? "이미 작아" : "이미 목표 크기 이하라";
  const message = !kept ? applyBatch(env, results)
    : !made && !fail ? `${shrink ? "줄일" : "바꿀"} 그림이 없습니다(${kept > 1 ? `${kept}개 모두 ` : ""}${why} 그대로 두었습니다)`
    : `${made}개 ${shrink ? "줄임" : "바꿈"}, ${kept}개는 ${why} 그대로 둠${fail ? `, ${fail}개 실패` : ""}`;
  return { kind: "files", message, ...(made ? { dir } : {}), warn: batchWarn(results) };
}

/** 파일마다 차례로 — 하나가 실패해도 다음으로. 저장한 폴더(고른 곳, 없으면 첫 결과가 놓인 곳)도 돌려준다 */
/** emptyLabel: 만든 파일이 없는 줄을 결과 글에 부르는 이름 (나누기는 뽑을 것 없음, 용량 줄이기는 그대로 둠) */
async function eachFile(env: RunEnv, work: (f: FileEntry, step: { signal: AbortSignal; onProgress: (p: Progress) => void }) => Promise<{ output?: string; note?: string; empty?: boolean; warn?: boolean }>, emptyLabel = "뽑을 것 없음") {
  let ok = 0;
  let empty = 0;
  let check = 0;
  /** 만든 파일은 없는데 확인할 것이 있는 줄 (한도를 아직 넘어 그대로 둔 PDF) */
  let emptyWarn = 0;
  let first = "";
  for (const [i, f] of env.files.entries()) {
    if (env.signal.aborted) break;
    // 파일마다 몇 번째인지 알린다 (없으면 200개를 돌려도 끝없는 막대만 보였다)
    env.onProgress({ current: i, total: env.files.length, message: f.name });
    env.setRow(f.path, { status: "run" });
    // 파일 안 진행(OCR 쪽 등)은 그 파일 몫 안에서만 막대를 채우고 글을 덧붙인다: 넘기지 않아 큰 스캔 PDF 하나를 읽는 내내 0%였다
    const step = {
      signal: env.signal,
      onProgress: (p: Progress) => {
        if (env.signal.aborted) return;
        const part = p.total > 0 ? Math.min(1, Math.max(0, p.current / p.total)) : 0;
        env.onProgress({ current: i + part, total: env.files.length, message: p.message ? `${f.name}: ${p.message}` : f.name });
      },
    };
    try {
      const r = await work(f, step);
      if (r.empty) { env.setRow(f.path, { status: "wait", note: r.note, ...(r.warn ? { warn: true } : {}) }); empty++; if (r.warn) emptyWarn++; continue; }
      env.setRow(f.path, { status: "ok", output: r.output, note: r.note, ...(r.warn ? { warn: true } : {}) });
      if (r.warn) check++;
      if (!first && r.output) first = r.output;
      ok++;
    } catch (e) {
      if (isAbort(e)) { env.setRow(f.path, { status: "wait" }); break; }
      env.setRow(f.path, { status: "fail", error: errorText(e) });
      // 엔진을 죽인 파일만 실패로 두고, 다시 켜진 엔진에서 다음 파일을 이어 한다. 안 켜지면 남은 줄은 "대기"로 둔다
      const left = env.files.length - i - 1;
      if (left && !(await engineBack(e, env.signal))) throw new EngineGone(engineGone(ok + empty, left));
    }
  }
  // 멈추기로 끝났으면 완료로 알리지 않는다 (종전에는 "3개 완료, 27개 실패 또는 멈춤"이 초록 완료·끝 알림으로 떴다).
  // 만든 파일의 줄은 그대로 "완료"로 남는다
  if (env.signal.aborted) throw new DOMException("멈췄습니다", "AbortError");
  const fail = env.files.length - ok - empty;
  const message = `${ok}개 완료${empty ? `, ${empty}개는 ${emptyLabel}` : ""}${fail ? `, ${fail}개 실패 또는 멈춤` : ""}${check + emptyWarn ? `. ${check + emptyWarn}개는 확인할 것이 있습니다(목록의 경고 줄)` : ""}`;
  const dir = ok ? env.opts.outDir || dirName(first) : "";
  return { message, ...(dir ? { dir } : {}), ...(fail || emptyWarn ? { warn: true } : {}) };
}

export async function runTask(task: BatchTaskId, env0: RunEnv): Promise<Outcome | null> {
  const last = new Map<string, RowState["status"]>();
  const env: RunEnv = { ...env0, setRow: (p, s) => { last.set(p, s.status); env0.setRow(p, s); } };
  try {
    return await runOne(task, env);
  } catch (e) {
    for (const [p, st] of last) if (st === "run") env0.setRow(p, isAbort(e) ? { status: "wait" } : { status: "fail", error: errorText(e) });
    throw e;
  }
}

/** 합치기 응답의 실패 목록 (엔진이 넣지 못한 파일을 돌려준다, 계약 모양이 unknown 이라 여기서 읽는다) */
export function mergeFailed(r: unknown): BatchItemResult[] {
  const failed = (r as { failed?: unknown } | null)?.failed;
  return Array.isArray(failed) ? (failed as BatchItemResult[]) : [];
}

/** 합치기 응답의 안내 (합본으로 옮기지 못한 그림·각주·머리글 같은 것) */
export function mergeNotes(r: unknown): string[] {
  const warnings = (r as { warnings?: unknown } | null)?.warnings;
  return Array.isArray(warnings) ? warnings.filter((w): w is string => typeof w === "string") : [];
}

async function runOne(task: BatchTaskId, env: RunEnv): Promise<Outcome | null> {
  const { files, opts, signal, onProgress } = env;
  const paths = files.map((f) => f.path);
  const o = { signal, onProgress };
  files.forEach((f) => env.setRow(f.path, { status: "wait" }));

  switch (task) {
    case "convert": {
      startRows(env);
      const r = await rpc("convert_batch", { paths, format: opts.convertFormat, ...outDirOf(opts) }, live(env, batchRow));
      return { kind: "files", message: applyBatch(env, r.results), dir: r.output_dir, warn: batchWarn(r.results) };
    }
    case "hwpx": {
      startRows(env);
      const r = await rpc("to_hwpx_batch", { paths, preset: "auto", ...outDirOf(opts) }, live(env, batchRow));
      return { kind: "files", message: applyBatch(env, r.results), dir: r.output_dir, warn: batchWarn(r.results) };
    }
    case "stylecopy": {
      if (!opts.styleId) throw new Error("맞출 서식을 먼저 고르세요. 새로 쓰기 › 우리 서식으로 맞추기에서 서식을 저장할 수 있습니다.");
      startRows(env);
      const r = await rpc("style_apply", { source_paths: paths, style_id: opts.styleId, ...outDirOf(opts) }, live(env, batchRow));
      return { kind: "files", message: applyBatch(env, r.results), dir: r.output_dir, warn: batchWarn(r.results) };
    }
    case "redact": {
      startRows(env);
      const r = await rpc("redact_batch", { paths, rules: opts.rules, keep: env.keep ?? [], ...outDirOf(opts) }, live(env, redactRow));
      for (const it of r.results) env.setRow(it.path, redactRow(it));
      const ok = r.results.filter((x) => x.ok).length;
      // 덜 가려졌을 수 있는 사본은 "완료"에 묻히지 않게 따로 센다 (그대로 공개하면 개인정보가 나간다)
      const check = r.results.filter((x) => x.ok && x.residual).length;
      return { kind: "files", message: `${ok}개 완료${r.results.length - ok ? `, ${r.results.length - ok}개 실패` : ""}${check ? `. ${check}개는 남은 의심 곳이 있으니 사본을 열어 확인하세요` : ""}`, dir: r.output_dir, warn: ok < r.results.length || check > 0 };
    }
    case "pdf":
      return { kind: "files", ...(await eachFile(env, async (f, step) => {
        const r = await rpc("export_pdf", { path: f.path, ...(opts.outDir ? { output_path: joinPath(opts.outDir, `${stem(f.name)}.pdf`) } : {}) }, step);
        // 원본대로 그리지 못해 다른 방식으로 만든 PDF 는 "완료"에 묻히지 않게
        return { output: r.output_path, ...(r.warnings?.length ? { note: r.warnings.join(" "), warn: true } : {}) };
      })) };
    case "shrink":
      return { kind: "files", ...(await eachFile(env, async (f, step) => {
        const r = await rpc("pdf_shrink", { path: f.path, ...shrinkParams(opts.shrink), ...outDirOf(opts) }, step);
        // 사본을 만들지 않은 PDF(이미 한도 안·그림 없음·보안 PDF)는 완료가 아니라 그대로 둔 것: 한도를 아직 넘으면 경고 줄
        // (초록 "완료"로 세어 한도를 넘는 PDF 를 그대로 첨부했다)
        if (!r.output_path) return { empty: true, note: r.note, ...(r.under_target === false ? { warn: true } : {}) };
        const signed = /전자서명/.test(r.note ?? "");
        // 확인할 것(한도를 못 맞춤·서명이 풀림)은 앞에 적는다: 줄의 상태 칸은 좁아 뒤쪽 글이 잘린다
        const over = r.under_target === false;
        const heads = [over ? "한도를 아직 넘습니다" : "", signed ? "전자서명이 풀린 사본입니다" : ""].filter(Boolean);
        return { output: r.output_path, note: [...heads, shrinkSummary(r)].join(". "), ...(heads.length ? { warn: true } : {}) };
      }, "그대로 둠")) };
    case "join": {
      // 모두 한글이면 서식 그대로 HWPX 한 파일, 아니면 PDF 한 권 (쪽 번호·워터마크 없이)
      const first = files[0];
      const name = `${stem(first.name)}${files.length > 1 ? `_외${files.length - 1}건` : ""}_합본`;
      const dir = opts.outDir || env.defaultDir || dirName(first.path);
      paths.forEach((p) => env.setRow(p, { status: "run" }));
      if (joinTo(files.map((f) => f.format)) === "hwpx") {
        const out = joinPath(dir, `${name}.hwpx`);
        // 엔진은 output_path 를 돌려준다 (같은 이름이 있으면 (2) 를 붙인 경로). 계약 모양이 unknown 이라 여기서 읽는다
        const r = (await rpc("merge_files", { files: paths, output_path: out, mode: "native" }, o)) as { output_path?: string } | null;
        const bad = mergeFailed(r);
        files.forEach((f) => { const x = bad.find((b) => b.path === f.path); env.setRow(f.path, x ? { status: "fail", error: x.error } : { status: "ok" }); });
        return { kind: "single", message: `한글 파일 ${files.length - bad.length}개를 HWPX 한 파일로 합쳤습니다${bad.length ? ` (${bad.length}개는 넣지 못함)` : ""}`, path: r?.output_path || out, notes: mergeNotes(r) };
      }
      const r = await rpc("bundle_pdf", { paths, page_numbers: false, output_path: joinPath(dir, `${name}.pdf`) }, o);
      r.failed.forEach((x) => env.setRow(x.path, { status: "fail", error: x.error }));
      files.filter((f) => !r.failed.some((x) => x.path === f.path)).forEach((f) => { const w = noteFor(r.file_notes, f); env.setRow(f.path, w ? { status: "ok", note: w, warn: true } : { status: "ok" }); });
      return { kind: "single", message: `${num(r.page_count)}쪽짜리 PDF 한 권으로 합쳤습니다${r.failed.length ? ` (${r.failed.length}개는 넣지 못함)` : ""}`, path: r.output_path, notes: r.warnings ?? [] };
    }
    case "split":
      return { kind: "files", ...(await eachFile(env, async (f, step) => {
        if (f.format === "pdf") return splitPdf(env, f);
        const r = await rpc("split_hangul", { path: f.path, mode: opts.splitMode, ...(opts.outDir ? { output_dir: opts.outDir } : {}) }, step);
        return { output: r.output_dir, note: `${r.output_files.length}개로 나눔` };
      })) };
    case "ocr":
      return { kind: "files", ...(await eachFile(env, async (f, step) => {
        const r = await rpc("ocr", { input_path: f.path, ...(opts.outDir ? { output_path: joinPath(opts.outDir, `${stem(f.name)}.md`) } : {}) }, step);
        if (!r.success) throw new Error(r.error || "글자를 읽지 못했습니다");
        return { output: r.output_path, note: r.page_count ? `${num(r.page_count)}쪽 읽음` : undefined };
      })) };
    case "tables":
      return { kind: "files", ...(await eachFile(env, async (f, step) => {
        const r = await rpc("tables_extract", { path: f.path, format: opts.tablesFormat, only_data: true, allow_empty: true, ...(opts.outDir ? { output_path: joinPath(opts.outDir, `${stem(f.name)}_표.${opts.tablesFormat}`) } : {}) }, step);
        return r.tables.length ? { output: r.output_path, note: `표 ${r.tables.length}개` } : { empty: true, note: "표 없음" };
      })) };
    case "imgshrink":
    case "imgresize": {
      startRows(env);
      const size = task === "imgshrink" ? { shrink: true } : opts.imgBy === "scale" ? { scale: opts.imgScale } : { max_edge: opts.imgEdge };
      const r = await rpc("image_resize_batch", { paths, ...size, ...outDirOf(opts) }, live(env, imageRow));
      return imageOutcome(env, r.results, r.output_dir, task === "imgshrink");
    }
    case "imghwpx": {
      paths.forEach((p) => env.setRow(p, { status: "run" }));
      const r = await rpc("images_to_hwpx", { paths, ...outDirOf(opts) }, o);
      files.forEach((f) => { const x = r.failed.find((b) => b.path === f.path); env.setRow(f.path, x ? { status: "fail", error: x.error } : { status: "ok" }); });
      return { kind: "single", message: `그림 ${r.count}장을 한글 문서 하나로 합쳤습니다${r.failed.length ? ` (${r.failed.length}개는 넣지 못함)` : ""}`, path: r.output_path };
    }
    case "images":
      return { kind: "files", ...(await eachFile(env, async (f, step) => {
        const r = await rpc("extract_images", { path: f.path, allow_empty: true, ...(opts.outDir ? { output_dir: joinPath(opts.outDir, `${stem(f.name)}_그림`) } : {}) }, step);
        return r.count ? { output: r.output_dir, note: `그림 ${r.count}개` } : { empty: true, note: "그림 없음" };
      })) };
    case "bundle": {
      const r = await rpc("bundle_pdf", { paths, page_numbers: opts.pageNumbers, ...(opts.watermark ? { watermark: opts.watermark } : {}), ...(opts.outDir ? { output_path: joinPath(opts.outDir, `${stem(files[0].name)}${files.length > 1 ? `_외${files.length - 1}건` : ""}_합본.pdf`) } : {}) }, o);
      r.failed.forEach((x) => env.setRow(x.path, { status: "fail", error: x.error }));
      files.filter((f) => !r.failed.some((x) => x.path === f.path)).forEach((f) => { const w = noteFor(r.file_notes, f); env.setRow(f.path, w ? { status: "ok", note: w, warn: true } : { status: "ok" }); });
      return { kind: "single", message: `${num(r.page_count)}쪽짜리 합본을 만들었습니다${r.failed.length ? ` (${r.failed.length}개는 넣지 못함)` : ""}`, path: r.output_path, notes: r.warnings ?? [] };
    }
    case "collect": {
      paths.forEach((p) => env.setRow(p, { status: "run" }));
      const g = env.gather;
      const roster = opts.roster.split("\n").map((x) => x.trim()).filter(Boolean);
      const rows = live(env, (it: BatchItemResult) => (it.ok ? { status: "run", note: "읽음" } : { status: "fail", error: it.error }));
      const r = await rpc("collect_gather", {
        paths, roster, use_ai: !!g?.ai && opts.gatherAi,
        ...(opts.deadline.trim() ? { deadline: opts.deadline.trim() } : {}),
        ...(g?.previous ? { output_path: g.previous, overwrite: !!g.overwrite } : opts.outDir ? { output_dir: opts.outDir } : {}),
        // 읽은 파일마다 줄을 채운다 (끝날 때까지 모두 "하는 중"이었다). 진행 막대는 뒤로 가지 않게 (AI 뽑기 단계)
      }, { ...rows, onProgress: rising(rows.onProgress) });
      // 제출 현황의 전체 경로로 부서를 찾는다 (하위 폴더의 같은 이름 파일도 가른다)
      const dept = new Map(r.status.flatMap((s) => s.paths.map((p) => [p, s.dept] as const)));
      const deptOf = (f: FileEntry) => dept.get(f.path);
      for (const f of files) {
        const bad = r.failed.find((x) => x.path === f.path);
        const sep = r.separate.find((x) => x.path === f.path);
        // 앞서 만든 수합 결과는 모으지 않았다 (모음으로 적으면 들어간 줄 알았다)
        const own = r.skipped?.includes(f.path);
        env.setRow(f.path, bad ? { status: "fail", error: bad.error } : { status: "ok", note: own ? "앞 수합 결과라 뺌" : sep ? "따로 확인" : deptOf(f) || "모음" });
      }
      // 사람이 센 것은 낸 파일 수다 ("12줄을"은 무엇의 줄인지 몰랐다). 효과 집계와 같은 수 (뺀 판·따로 볼 문서·못 읽음 제외)
      const got = r.submissions;
      // 같은 파일 바꾸기가 엑셀에서 고친 앞 결과를 백업으로 남겼으면 알린다 (손본 내용이 사라진 것처럼 보였다)
      const kept = r.backup_path ? ` · 덮기 전 앞 결과를 ${baseName(r.backup_path)} 이름으로 남겼습니다` : "";
      const message = got > 0
        ? `제출물 ${got}개를 엑셀 한 장으로 모았습니다${r.rows !== got ? ` (${r.rows}줄)` : ""}${r.separate.length ? ` · 따로 볼 문서 ${r.separate.length}개` : ""}`
        : `모을 수 있는 제출물이 없습니다. 따로 볼 문서 ${r.separate.length}개의 까닭을 확인하세요`;
      return { kind: "gather", message: message + kept, result: r };
    }
    case "print": {
      startRows(env);
      const r = await rpc("print_files", { files: paths, ...(opts.printer ? { printer: opts.printer } : {}) }, live(env, (it: BatchItemResult) => (it.ok ? { status: "ok", note: "보냄" } : { status: "fail", error: it.error })));
      for (const f of files) {
        const bad = r.failed.find((x) => x.file === f.path);
        const w = noteFor(r.file_notes, f);
        env.setRow(f.path, bad ? { status: "fail", error: bad.reason } : w ? { status: "ok", note: `보냄. ${w}`, warn: true } : { status: "ok", note: "보냄" });
      }
      return { kind: "files", message: `${r.queued}개를 프린터로 보냈습니다${r.failed.length ? `, ${r.failed.length}개는 보내지 못함` : ""}${r.warnings?.length ? ". 다른 방식으로 그린 문서는 줄의 안내를 확인하세요" : ""}`, warn: r.failed.length > 0 || !!r.warnings?.length };
    }
    case "extract": {
      const columns = opts.columns.split(",").map((s) => s.trim()).filter(Boolean);
      const r = await rpc("ai_extract", { paths, columns, ...(opts.outDir ? { output_path: joinPath(opts.outDir, "항목 뽑기.xlsx") } : {}) }, o);
      r.failed.forEach((x) => env.setRow(x.path, { status: "fail", error: x.error }));
      // 길어서 일부만 읽은 문서는 줄에 밝힌다 (빈칸이 "문서에 없음"이 아니라 "보지 못함"일 수 있다)
      const partial = new Set(r.partial ?? []);
      const masked = new Set(r.masked ?? []);
      const blanked = new Map((r.blanked ?? []).map((b) => [b.path, b.columns.join(", ")]));
      const unseen = new Set(r.unseen ?? []);
      // 비운 칸이 있어도 ● 남음·일부만 읽음을 덮지 않고 함께 적는다
      const noteOf = (path: string) => {
        const left = [masked.has(path) ? "● 남음: 원문에서 확인" : partial.has(path) ? "일부만 읽음" : "", unseen.has(path) ? "화면에 보이지 않는 글이 든 문서: 원문과 견주세요" : ""].filter(Boolean).join(". ");
        if (blanked.has(path)) return { note: `비워 둠: ${blanked.get(path)}. 원문에서 옮기세요${left ? `. ${left}` : ""}`, warn: true };
        return left ? { note: left, ...(unseen.has(path) ? { warn: true } : {}) } : {};
      };
      files.filter((f) => !r.failed.some((x) => x.path === f.path)).forEach((f) => env.setRow(f.path, { status: "ok", ...noteOf(f.path) }));
      return { kind: "extract", message: `${r.rows.length}개 문서에서 뽑았습니다${partial.size ? ` (${partial.size}개는 길어서 항목과 가까운 대목만 읽음. 빈칸은 원문에서 확인하세요)` : ""}${masked.size ? ` · ${masked.size}개 문서는 가린 개인정보 일부를 되돌리지 못해 칸에 ● 가 남았습니다. 원문을 보고 고치세요` : ""}${blanked.size ? ` · ${blanked.size}개 문서는 AI가 글이 아닌 값을 줘 일부 칸을 비워 두었습니다. 줄에 적힌 항목을 원문에서 옮기세요` : ""}${unseen.size ? ` · ${unseen.size}개 문서에는 화면에 보이지 않는 글(흰 글자 등)이 있습니다. 뽑은 값을 원문과 견주세요` : ""}`, path: r.output_path, columns, rows: r.rows };
    }
    case "search": {
      const r = await rpc("search_files", { paths, query: opts.query.trim(), max_hits: 20 }, o);
      for (const f of files) {
        const hit = r.results.find((x) => x.path === f.path);
        env.setRow(f.path, hit && hit.hits.length ? { status: "ok", note: `${hit.hits.length}곳` } : { status: "wait", note: "없음" });
      }
      return { kind: "search", message: `${r.searched}개 문서 중 ${r.results.filter((x) => x.hits.length).length}개에서 찾았습니다${r.failed ? `, ${r.failed}개는 읽지 못함` : ""}`, query: opts.query.trim(), results: r.results };
    }
    case "values": {
      const made = env.values;
      const changes = made?.changes ?? filledChanges(opts.changes);
      startRows(env);
      const r = await rpc("values_replace", { paths, changes, ...(made ? { except: made.except } : { dry_run: true }), ...outDirOf(opts) }, live(env, valueRow(!!made)));
      for (const d of r.results) env.setRow(d.path, valueRow(!!made)(d));
      const failed = r.results.filter((d) => !d.ok).length;
      const manual = r.results.reduce((n, d) => n + d.manual.length, 0);
      const tail = [failed ? `${num(failed)}개는 ${made ? "만들지" : "읽지"} 못했습니다` : "", manual ? `직접 고칠 곳이 ${num(manual)}곳 있습니다` : ""].filter(Boolean).map((x) => `. ${x}`).join("");
      if (made) {
        const ok = r.results.filter((d) => d.output_path);
        const check = ok.filter((d) => d.warnings?.length).length;
        return { kind: "values", made: true, changes, results: r.results, warn: !!failed || !!manual || !!check || !ok.length, message: `고친 사본 ${num(ok.length)}개를 만들었습니다. 바꾼 곳은 모두 ${num(ok.reduce((n, d) => n + (d.replaced ?? 0), 0))}곳이고 원본은 그대로입니다${check ? `. ${num(check)}개는 확인할 것이 있습니다` : ""}${tail}.` };
      }
      const docs = r.results.filter((d) => d.found);
      const spots = docs.reduce((n, d) => n + d.found, 0);
      return { kind: "values", changes, results: r.results, warn: !!failed || !!manual, message: spots ? `문서 ${num(docs.length)}개에서 바뀔 곳 ${num(spots)}곳을 찾았습니다. 바꾸지 않을 곳은 체크를 끄세요${tail}.` : `옛 값이 든 곳${manual ? " 가운데 바로 고칠 수 있는 곳이 없습니다" : "을 찾지 못했습니다"}${tail}.` };
    }
    case "receipt": {
      paths.forEach((p) => env.setRow(p, { status: "run" }));
      const r = await rpc("receipt_read", { paths, ai: !!env.receiptAi }, o);
      for (const f of files) {
        const mine = r.receipts.filter((x) => x.path === f.path);
        const ok = mine.filter((x) => x.ok).length;
        env.setRow(f.path, ok ? { status: "ok", note: mine.length > 1 ? `영수증 ${ok}장` : "읽음" } : { status: "fail", error: mine[0]?.error ?? "읽지 못했습니다" });
      }
      const ok = r.receipts.filter((x) => x.ok).length;
      const message = ok
        ? `영수증 ${ok}장을 읽었습니다. 아래 표에서 값을 확인하고 지출조서로 저장하거나 복사하세요`
        : "영수증을 하나도 읽지 못했습니다. 영수증이 잘 보이게 다시 찍거나 스캔한 뒤 넣으세요.";
      return { kind: "receipt", message, result: r, ...(opts.outDir ? { outDir: opts.outDir } : {}) };
    }
    case "mailmerge": {
      const r = await rpc("mail_merge", { data_path: opts.dataPath, ...(opts.templatePath ? { template_path: opts.templatePath } : { template: opts.template }), ...(opts.nameColumn.trim() ? { name_column: opts.nameColumn.trim() } : {}), ...(opts.groupColumn ? { group_column: opts.groupColumn } : {}), org: mergeOrgOn(opts), ...outDirOf(opts) }, o);
      const message = r.outputs.length
        ? `${r.outputs.length}장을 만들었습니다${r.failed.length ? `. ${r.failed.length}줄은 만들지 못했습니다` : ""}`
        : "한 장도 만들지 못했습니다. 아래 줄마다 이유를 보고 명부를 고친 뒤 다시 하세요.";
      return { kind: "mailmerge", message, result: r };
    }
    default:
      return null;
  }
}

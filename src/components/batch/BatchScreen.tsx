/** 여러 파일 한꺼번에: 파일 넣기 → 할 일·설정 → 아래 고정 시작, 끝나면 결과를 맨 위에. 문서 수합(늦게 온 파일 이어 넣기)·폴더 지켜보기 */

import "./batch.css";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Circle, ExternalLink, FilePlus2, FolderOpen, FolderPlus, Loader2, Play, RotateCcw, Sparkles, Trash2, XCircle, Layers } from "lucide-react";
import { useFileMenu } from "../common/file-menu";
import type { FileEntry } from "../../lib/contract";
import { useApp, type BatchTaskId } from "../../state/app";
import { rpc, errorText } from "../../lib/rpc";
import { notifySystem, pickFiles, pickFolder } from "../../lib/native";
import { baseName, dirName, fileSize, joinPath, num, stem } from "../../lib/format";
import { useTask } from "../../hooks/useTask";
import { focusAfterRemove } from "../../lib/focus-after-remove";
import { detectFileType } from "../../utils/fileType";
import { ScreenHeader } from "../shell/ScreenHeader";
import { Button } from "../ui/Button";
import { askQuit, useAsk } from "../ui/useAsk";
import { onQuitGuard } from "../../lib/quit";
import { ErrorLine, Note, Working } from "../common/Status";
import { FormatBadge } from "../common/FormatBadge";
import { OrderList } from "../common/OrderList";
import { MergeOrderDialog } from "../pipeline/MergeOrderDialog";
import type { ImportedFile, MergeMode } from "../../types/pipeline";
import { TASKS, GROUPS, DEFAULT_OPTS, accepts, resultLine, type BatchOpts } from "./tasks";
import { mergeFailed, mergeNotes, runTask, type Outcome, type RowState, type RunEnv } from "./runners";
import { TaskOptions } from "./TaskOptions";
import { keepFromSettings } from "../workbench/tools/ReviewTool";
import { BatchResults } from "./BatchResults";
import { changesIssue, filledChanges } from "./ValuesOptions";
import { leftIn, spotKey } from "./ValuesResult";
import { WatchPanel } from "./WatchPanel";

const toImported = (f: FileEntry): ImportedFile => ({ path: f.path, name: f.name, size: f.size, type: detectFileType(f.name) });

/** 목록에 담는 파일 합계 상한 (엔진 scan_paths 가 한 번에 담는 수와 같다). 넣을 때마다 2,000개씩 늘어 6,000줄을 다 그리면 요소 9만 개였다 */
const MAX_LIST = 2000;
/** 한 번에 그리는 줄 수 ("더 보기"로 늘린다) */
const PAGE = 100;

function RowStatus({ s }: { s?: RowState }) {
  if (!s || (s.status === "wait" && !s.note)) return <span className="kd-status"><Circle size={13} /> 대기</span>;
  if (s.status === "run") return <span className="kd-status" data-tone="busy"><Loader2 size={13} className="kd-spin" /> 하는 중</span>;
  // 만들지 않고 그대로 둔 줄에 확인할 것이 있으면(한도를 아직 넘는 PDF) 경고로
  if ((s.status === "ok" || s.status === "wait") && s.warn) return <span className="kd-status" data-tone="warn" title={s.note}><AlertTriangle size={13} /> <span className="kd-status-note" style={{ whiteSpace: "normal" }}>{s.note ?? "확인 필요"}</span></span>;
  if (s.status === "ok") return <span className="kd-status" data-tone="ok" title={s.note}><CheckCircle2 size={13} /> <span className="kd-status-note">{s.note ?? "완료"}</span></span>;
  if (s.status === "fail") return <span className="kd-status" data-tone="err"><XCircle size={13} /> 실패</span>;
  return <span className="kd-status" title={s.note}><Circle size={13} /> <span className="kd-status-note">{s.note}</span></span>;
}

/** 파일 목록 한 줄. 진행 알림마다 화면 전체가 다시 그려져도 상태가 그대로인 줄은 다시 그리지 않는다
 *  (파일마다 진행 알림이 두 번 와서, 파일 수백 개를 돌리면 줄마다 수백 번씩 다시 그렸다) */
type RowAct = {
  menu: (e: React.MouseEvent, f: FileEntry, s: RowState | undefined, off: boolean) => void;
  remove: (path: string) => void;
  reveal: (path: string) => void;
};
const FileRow = memo(function FileRow({ f, s, off, busy, act }: { f: FileEntry; s?: RowState; off: boolean; busy: boolean; act: RowAct }) {
  return (
    <li className="kd-filerow" data-off={off} onContextMenu={(e) => act.menu(e, f, s, off)}>
      <FormatBadge format={f.format} />
      <span className="min-w-0 flex-1">
        <span className="kd-row-title block" style={{ overflowWrap: "anywhere" }}>{f.name}</span>
        <span className="kd-row-desc block" title={s?.output ?? f.path}>{off ? "이 일에는 쓰지 않는 형식" : s?.error ?? (s?.output ? baseName(s.output) : `${baseName(dirName(f.path))} 폴더 · ${fileSize(f.size)}`)}</span>
      </span>
      <RowStatus s={s} />
      {s?.output && <button type="button" className="kd-link kd-small kd-hit32 flex-none" onClick={() => act.reveal(s.output!)}>폴더에서 보기</button>}
      <button type="button" className="kd-icon-btn" disabled={busy} onClick={() => act.remove(f.path)} aria-label={`${f.name} 빼기`}><Trash2 size={14} /></button>
    </li>
  );
});

export function BatchScreen({ active }: { active: boolean }) {
  const { batchIntent, registerDrop, dragTarget, setBadge, ai, toast, settings, startCompare, startPdf, uiMode, openSettings } = useApp();
  const mainRef = useRef<HTMLDivElement>(null);
  const menu = useFileMenu();
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [skipped, setSkipped] = useState(0);
  // 목록 상한(MAX_LIST)을 넘어 넣지 않은 파일 수, 그린 줄 수
  const [capped, setCapped] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  // 서무가 가장 품이 많이 드는 일 (부서 제출물 모으기)
  const [task, setTask] = useState<BatchTaskId>("collect");
  const [opts, setOpts] = useState<BatchOpts>(DEFAULT_OPTS);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  /** 지금 줄 상태의 주인인 실행 번호. 멈춘 뒤에도 엔진이 하던 파일을 끝내 알려 오므로, 할 일을 바꾸거나 새로 시작한 뒤에 온 앞 실행의 알림은 적지 않는다
   *  (그림 크기 바꾸기를 멈추고 개인정보 가리기를 고르면, 시작도 안 한 가리기의 줄이 "완료"가 됐다) */
  const runNo = useRef(0);
  const clearRows = useCallback(() => { runNo.current++; setRows({}); }, []);
  const rowsOfRun = () => {
    const mine = ++runNo.current;
    return (p: string, s: RowState) => { if (mine === runNo.current) setRows((r) => ({ ...r, [p]: s })); };
  };
  const [dialog, setDialog] = useState<"" | "merge">("");
  const [watchCount, setWatchCount] = useState(0);
  // 문서 수합: 앞서 만든 엑셀 + 그 뒤에 더 넣은 파일 수 (다시 만들 때 같은 파일을 바꿀지 묻는다)
  const [gatherPrev, setGatherPrev] = useState("");
  const [late, setLate] = useState(0);
  const lateRef = useRef({ task, gatherPrev });
  lateRef.current = { task, gatherPrev };
  /** 바뀐 값 맞추기: 바꾸지 않을 곳 (ValuesResult 의 spotKey) */
  const [skips, setSkips] = useState<ReadonlySet<string>>(new Set());
  const onSkip = useCallback((key: string, skip: boolean) => setSkips((s) => { const n = new Set(s); if (skip) n.add(key); else n.delete(key); return n; }), []);
  // 한 번 더 하기를 멈추거나 실패해도 앞 결과는 남긴다: 사람이 고친 영수증 표, 수합 결과 카드, 만든 묶음의 합치기·인쇄 단추가 여기 달려 있다
  // 끄기 전 물음은 아래 onQuitGuard 가 따로 한다 (공용 물음에 또 적지 않는다)
  const run = useTask<Outcome | null>({ keepOnFail: true, name: false });
  const runBusy = run.busy;
  // 줄 동작은 고정한 함수로 넘기고 그때그때 지금 값(메뉴·알림·진행 중·파일 수)을 읽는다: 줄이 다시 그려지지 않게
  const rowLive = useRef({ menu, toast, busy: runBusy, lone: files.length < 2 });
  rowLive.current = { menu, toast, busy: runBusy, lone: files.length < 2 };
  const rowAct = useMemo<RowAct>(() => {
    const fail = (err: unknown) => rowLive.current.toast(errorText(err), "error");
    const remove = (path: string) => {
      const view = viewRef.current;
      refocus.current = view.findIndex((x) => x.path === path);
      refocusTo.current = view[refocus.current + 1]?.path ?? "";
      setFiles((prev) => prev.filter((x) => x.path !== path));
    };
    const reveal = (path: string) => void rpc("reveal_file", { path }).catch(fail);
    return {
      remove,
      reveal,
      menu: (e, f, s, off) => {
        const { menu: m, busy, lone } = rowLive.current;
        m.open(e, f.path, {
          before: s?.output ? [
            { label: "만든 파일 열기", icon: <ExternalLink size={14} />, onClick: () => void rpc("open_file", { path: s.output! }).catch(fail) },
            { label: "만든 파일을 폴더에서 보기", icon: <FolderOpen size={14} />, onClick: () => reveal(s.output!) },
          ] : [],
          after: [
            { label: "목록에서 빼기", icon: <Trash2 size={14} />, disabled: busy, hint: busy ? "작업이 끝난 뒤 뺄 수 있습니다" : undefined, onClick: () => remove(f.path) },
            ...(off ? [] : [{ label: "이 파일만 남기기", disabled: busy || lone, onClick: () => setFiles([f]) }]),
          ],
        });
      },
    };
  }, []);
  const filesRef = useRef(files);
  filesRef.current = files;
  // "더 보기" 뒤에 있는 실패·확인할 파일: 결과가 "2개 실패"라는데 그린 100줄에 없으면 어느 파일인지(덜 가린 사본이 무엇인지) 모른다.
  // 목록 위에 따로 보인다. 모두 실패해도 그리는 줄이 다시 수천이 되지 않게 이것도 100줄까지
  const behind = files.slice(limit).filter((f) => rows[f.path]?.status === "fail" || rows[f.path]?.warn);
  const behindShown = behind.slice(0, PAGE);
  /** 화면에 그린 줄 차례 (뺀 줄 자리로 초점을 옮길 때) */
  const viewRef = useRef<FileEntry[]>([]);
  viewRef.current = [...behindShown, ...files.slice(0, limit)];
  // 뺀 줄 자리: 다시 그린 뒤 그 자리에 온 줄(마지막 줄이었으면 앞 줄)의 빼기로, 다 빠졌으면 파일 고르기(·추가)로 초점을 옮긴다
  // (누른 빼기·모두 빼기 단추가 사라져 초점이 본문으로 빠졌다)
  const refocus = useRef<number | null>(null);
  /** 뺀 줄의 다음 줄. 위에 모아 둔 실패 줄이 빈자리만큼 아래 목록으로 내려오면 차례 번호가 하나 밀려 그다음 줄로 갔다 */
  const refocusTo = useRef("");
  const fileBox = useRef<HTMLElement>(null);
  const pickBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const at = refocus.current;
    const next = viewRef.current.findIndex((x) => x.path === refocusTo.current);
    refocus.current = null;
    refocusTo.current = "";
    if (at !== null) focusAfterRemove(fileBox.current?.querySelectorAll(".kd-filetable > *, .kd-order > *"), next >= 0 ? next : at, pickBtn.current);
  }, [files]);
  const busyRef = useRef(false);
  busyRef.current = run.busy;
  const handled = useRef(0);
  const { ask, dialog: askDialog } = useAsk();
  // 일괄 작업이 도는 중에 완전 종료·⌘Q 를 누르면 묻는다 (묻지 않고 엔진째 꺼져 남은 파일은 만들지 않은 채 아무 알림도 없었다)
  useEffect(() => onQuitGuard(async () => !runBusy || askQuit(ask, "여러 파일 작업이 도는 중입니다", "지금 끄면 아직 하지 않은 파일은 만들지 않습니다. 끝까지 하게 두려면 취소를 누르세요.", "멈추고 끄기")), [runBusy, ask]);
  /** 결과의 지출조서 표를 사람이 고쳤고 아직 저장 전이다 (ReceiptEditor 가 알린다) */
  const receiptEdited = useRef(false);
  const onReceiptEdited = useCallback((v: boolean) => { receiptEdited.current = v; }, []);
  /** 결과를 지우기 전에: 고친 지출조서 표가 있으면 묻는다 (지워도 되면 true). 사람이 고친 값이 말없이 사라지지 않게.
   *  표시는 표가 실제로 내려갈 때(ReceiptEditor 정리) 내린다: 멈추거나 실패한 다시 하기는 앞 표를 남긴다 */
  const dropEdits = useCallback(async () => {
    if (!receiptEdited.current) return true;
    const a = await ask({
      title: "고친 지출조서 표가 있습니다",
      body: <p className="kd-text">계속하면 결과에서 고친 표가 사라집니다. 표 두기를 누르면 하려던 일은 하지 않으니, 표 아래 HWPX 저장·열기나 표 복사를 한 뒤 다시 하세요.</p>,
      choices: [{ id: "cancel", label: "표 두기", variant: "secondary" }, { id: "drop", label: "표 버리고 계속" }],
    });
    return a === "drop";
  }, [ask]);
  const def = TASKS.find((t) => t.id === task)!;
  // 쉬운 화면은 자주 쓰는 일만 (지금 고른 일은 늘 보임)
  // 쉬운 화면에서 "더 보기"는 이 목록만 펼친다 (앱 전체를 모든 기능 화면으로 말없이 바꾸면 메뉴·홈까지 바뀌었다)
  const [moreTasks, setMoreTasks] = useState(false);
  const shown = TASKS.filter((t) => uiMode === "full" || moreTasks || !t.adv || t.id === task);
  const usable = useMemo(() => files.filter((f) => accepts(def, f)), [files, def]);
  // 차례 목록에 넘기는 값은 바뀔 때만 새로: 그릴 때마다 새 배열이면 진행 알림마다 모든 줄을 다시 그렸다
  const orderItems = useMemo(() => usable.map((f) => f.path), [usable]);
  const orderNotes = useMemo(() => Object.fromEntries(usable.filter((f) => rows[f.path]?.status === "fail").map((f) => [f.path, `넣지 못함: ${rows[f.path]?.error ?? "읽지 못했습니다"}`])), [usable, rows]);

  const add = useCallback(async (paths: string[], replace = false) => {
    if (!paths.length) return [];
    try {
      const r = await rpc("scan_paths", { paths, pictures: true });
      // 훑는 사이(큰 폴더는 몇 초) 작업을 시작했으면 넣지 않는다: 넣으면 아래에서 도는 작업을 끊고 결과 줄을 지운다
      if (busyRef.current) { toast("작업 중에는 파일을 넣을 수 없습니다. 끝나거나 멈춘 뒤 넣으세요.", "info"); return []; }
      // 새 파일이 들면 아래에서 앞 결과를 지운다: 고친 지출조서 표가 있으면 먼저 묻는다 (넘어온 요청(replace)은 부른 쪽이 이미 물었다).
      // 그만두면 목록·알림을 하나도 바꾸지 않는다
      if (!replace && receiptEdited.current) {
        const known = new Set(filesRef.current.map((f) => f.path));
        if (r.files.some((f) => !known.has(f.path)) && !(await dropEdits())) return filesRef.current;
      }
      setSkipped(r.skipped);
      // 문서가 아주 많은 폴더는 앞의 2,000개만 담긴다: 말없이 빼면 수합·찾기가 일부만으로 끝난 줄 모른다
      if (r.truncated) toast("문서가 2,000개를 넘거나 폴더가 12단계보다 깊어 일부만 올렸습니다. 나머지는 폴더를 나눠 다시 넣으세요.", "error");
      const base = replace ? [] : filesRef.current;
      const have = new Set(base.map((f) => f.path));
      const all = r.files.filter((f) => !have.has(f.path));
      // 합계 상한을 넘는 것은 넣지 않고 그 수를 알린다 (말없이 빼면 일부만으로 끝난 줄 모른다)
      const fresh = all.slice(0, Math.max(0, MAX_LIST - base.length));
      const over = all.length - fresh.length;
      setCapped(over);
      if (over) toast(`여러 파일 목록은 ${num(MAX_LIST)}개까지 담습니다. ${num(over)}개는 넣지 않았습니다. 지금 목록을 끝낸 뒤 나머지를 넣으세요.`, "error");
      if (replace) setLimit(PAGE);
      const added = fresh.length;
      const merged = [...base, ...fresh];
      filesRef.current = merged;
      setFiles(merged);
      const { task: t, gatherPrev: prev } = lateRef.current;
      if (!replace && t === "collect" && prev && added) setLate((n) => n + added);
      if (replace) { setGatherPrev(""); setLate(0); }
      // 목록이 실제로 바뀌었을 때만 앞 결과를 지운다 (이미 있는 파일을 다시 놓았다고 고치던 영수증 표가 사라지면 안 된다)
      if (replace || added) { run.reset(); clearRows(); }
      return replace ? r.files : merged;
    } catch (e) {
      toast(`파일 목록을 만들지 못했습니다: ${errorText(e)}`, "error");
      return [];
    }
  }, [toast, run, dropEdits, clearRows]);

  useEffect(() => registerDrop("batch", (p) => {
    if (busyRef.current) { toast("작업 중에는 파일을 넣을 수 없습니다. 끝나거나 멈춘 뒤 넣으세요.", "info"); return; }
    // 파일 목록을 쓰지 않는 일(명부로 여러 장 만들기)에서는 받지 않는다: 받으면 보이지 않는 목록에 쌓이고 결과만 지워진다
    if (TASKS.find((t) => t.id === lateRef.current.task)?.min === 0) { toast(lateRef.current.task === "watch" ? "폴더 지켜보기는 아래 고르기로 지켜볼 폴더를 정합니다. 놓은 파일은 넣지 않았습니다." : "이 일은 명부와 양식을 아래 칸에서 고릅니다. 놓은 파일은 넣지 않았습니다.", "info"); return; }
    void add(p);
  }), [registerDrop, add, toast]);
  // 늦게 온 파일을 넣으면 다시 만들기 묻는 곳이 보이게 (결과 아래쪽에서 눌러도)
  useEffect(() => { if (late > 0) document.getElementById("gather-late")?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [late]);
  useEffect(() => setBadge("batch", run.busy ? "진행" : watchCount ? `지켜봄 ${watchCount}` : undefined), [run.busy, watchCount, setBadge]);

  /** again: 문서 수합을 앞서 만든 엑셀로 다시 만들기 (overwrite 면 같은 파일을 바꾸고, 아니면 번호 붙은 새 파일).
   *  asked: 부른 쪽이 고친 표를 버릴지 이미 물었다 (넘어온 요청) */
  const start = useCallback(async (list = usable, t = task, again?: { overwrite: boolean }, asked = false, values?: RunEnv["values"]) => {
    // 새 결과가 고친 지출조서 표를 덮는다 (한 번 더 하기)
    if (!asked && !(await dropEdits())) return;
    if (t === "merge") { setDialog("merge"); return; }
    // 명부 줄마다 한 장: 명부를 잘못 골랐으면 수백 장이 말없이 생겼다 → 장수를 먼저 확인한다
    if (t === "mailmerge") {
      const n = opts.mergeDocs;
      const a = await ask({
        title: "명부로 여러 장 만들기",
        body: <p className="kd-text">{n ? `명부 ${num(opts.mergeRows)}줄로 문서 ${num(n)}장을 만듭니다.` : "명부의 줄마다 문서를 한 장씩 만듭니다."} 계속할까요?</p>,
        choices: [{ id: "cancel", label: "취소", variant: "secondary" }, { id: "go", label: n ? `${num(n)}장 만들기` : "만들기" }],
      });
      if (a !== "go") return;
    }
    const gather = { ai: !!ai?.configured, ...(again && gatherPrev ? { previous: gatherPrev, overwrite: again.overwrite } : {}) };
    const setRow = rowsOfRun();
    const outcome = await run.run((ctx) => runTask(t, { ...ctx, files: list, opts, gather, values, keep: keepFromSettings(settings?.org), receiptAi: !!ai?.configured && !ai.is_cloud, defaultDir: settings?.convert.output_dir || undefined, setRow }));
    if (outcome?.kind === "values") setSkips(new Set());
    if (outcome?.kind === "gather") { setGatherPrev(outcome.result.output_path); setLate(0); }
    // 결과는 맨 위에 나온다: 작은 화면에서도 보이게 올린다
    if (outcome) mainRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    if (outcome) void notifySystem("KorDoc AI: 여러 파일 작업 끝", outcome.message);
  }, [usable, task, opts, run, ai, gatherPrev, dropEdits, ask]);

  // 홈·우클릭·예제에서 넘어온 파일과 할 일 (우클릭은 바로 시작)
  useEffect(() => {
    if (!batchIntent || batchIntent.nonce === handled.current) return;
    handled.current = batchIntent.nonce;
    // 일하는 중에 넘어온 요청(탐색기 우클릭 등)은 받지 않는다: 받으면 도는 작업의 파일 목록·결과 줄이 새 것과 섞인다
    if (busyRef.current) { toast("앞 작업이 끝나지 않아 새 요청을 받지 못했습니다. 끝나거나 멈춘 뒤 다시 하세요.", "info"); return; }
    const { paths, task: t, autoRun, fallback } = batchIntent.value;
    // 넘어온 파일은 목록을 바꾸며 앞 결과를 지운다. 고친 지출조서 표가 있으면: 빠른 동작이 실패해 넘어온 것(사용자가 이 화면을 부른 게 아니다)은
    // 받지 않고 알리기만, 사용자가 부른 것(카드의 본창에서 열기·홈 빠른 작업·우클릭)은 묻는다
    if (fallback && paths.length && receiptEdited.current) {
      toast(`고친 지출조서 표가 있어 넘어온 파일 ${num(paths.length)}개를 목록에 넣지 않았습니다. 표를 저장한 뒤 그 파일을 이 화면에 끌어다 놓으세요.`, "info");
      return;
    }
    void (async () => {
      // 파일 없이 다른 할 일로 넘어온 요청(홈의 할 일 카드)도 왼쪽 목록에서 바꿀 때처럼 앞 결과를 지운다:
      // 두면 하지도 않은 새 할 일 화면에 앞 일의 결과 카드와 줄 결과가 남고 "한 번 더 하기"가 다른 일을 돌렸다
      const switched = !!t && t !== task && !paths.length;
      if ((paths.length || switched) && !(await dropEdits())) return;
      if (t) {
        setTask(t);
        // 고른 할 일이 왼쪽 목록 아래쪽이어도 보이게
        requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector(`.kd-tasklist [data-task="${t}"]`)?.scrollIntoView({ block: "nearest" })));
      }
      if (switched) { run.reset(); clearRows(); }
      const list = paths.length ? await add(paths, true) : files;
      const d = TASKS.find((x) => x.id === (t ?? task))!;
      const ok = list.filter((f) => accepts(d, f));
      // 파일이 넘어왔거나 할 일을 바꿨으면 위에서 이미 물었다 (지운 표는 아직 화면에서 안 내려가 표시가 남아 있다)
      if (autoRun && t && ok.length >= Math.max(1, d.min)) void start(ok, t, undefined, paths.length > 0 || switched);
    })();
    // 넘어온 요청마다 한 번
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchIntent]);

  const runMerge = (ordered: ImportedFile[], mode: MergeMode, outDir?: string) => {
    setDialog("");
    const dir = outDir || opts.outDir || settings?.convert.output_dir || dirName(ordered[0].path);
    const ext = mode === "native" ? (ordered[0].type === "hwp" ? "hwpx" : ordered[0].type) : "md";
    const out = joinPath(dir, `${stem(ordered[0].name)}${ordered.length > 1 ? `_외${ordered.length - 1}건` : ""}_합본.${ext}`);
    // PDF 끼리 합치기는 합본 PDF 와 같은 길 하나로. 다만 "그대로" 합친다: 이 일의 옵션 칸에는 쪽 번호·워터마크가 없으니
    // 합본 PDF 에서 골라 둔 값(쪽 번호 추가)이 몰래 찍히면 안 된다
    if (ext === "pdf") { void bundle(ordered.map((f) => f.path), outDir, true); return; }
    runNo.current++; // 앞서 멈춘 일의 늦은 알림이 이 줄들에 섞이지 않게
    void run.run(async ({ signal, onProgress }) => {
      // 파일마다 읽는 진행은 엔진 알림으로 (넘기지 않아 끝없는 막대만 보였다)
      const r = (await rpc("merge_files", { files: ordered.map((f) => f.path), output_path: out, mode }, { signal, onProgress })) as { output_path?: string } | null;
      const bad = mergeFailed(r);
      setRows(Object.fromEntries(ordered.map((f) => { const x = bad.find((b) => b.path === f.path); return [f.path, x ? { status: "fail", error: x.error } : { status: "ok" }]; })));
      return { kind: "single", message: `문서 ${ordered.length - bad.length}개를 합쳤습니다${bad.length ? ` (${bad.length}개는 넣지 못함)` : ""}`, path: r?.output_path || out, notes: mergeNotes(r) };
    });
  };

  const bundle = (paths: string[], outDir?: string, plain = false) => {
    const list = paths.map((p) => files.find((f) => f.path === p)!).filter(Boolean);
    const setRow = rowsOfRun();
    return run.run((ctx) => runTask("bundle", { ...ctx, files: list, opts: { ...opts, outDir: outDir || opts.outDir, ...(plain ? { pageNumbers: false, watermark: "" } : {}) }, setRow }));
  };

  const needAi = !!def.ai && !ai?.configured;
  // 시작을 못 누르는 까닭 (단추 옆에 글로)
  const blockReason = needAi ? "이 일은 AI가 문서를 읽습니다. AI를 켠 뒤 다시 오세요."
    : def.min > 0 && !files.length ? "파일을 먼저 넣으세요."
    : usable.length < def.min ? (usable.length ? `파일이 ${def.min}개 이상 있어야 합니다.` : "넣은 파일 중에 이 일에 쓸 수 있는 형식이 없습니다.")
    : task === "extract" && !opts.columns.trim() ? "뽑을 항목을 적으세요."
    : task === "search" && !opts.query.trim() ? "찾을 낱말을 적으세요."
    : task === "values" && changesIssue(opts.changes) ? changesIssue(opts.changes)
    : task === "mailmerge" && !opts.dataPath ? "명부 파일을 고르세요."
    : task === "redact" && !opts.rules.length ? "가릴 것을 하나 이상 고르세요."
    : task === "print" && !opts.printer && !opts.printDefault ? "프린터를 찾는 중이거나 연결된 프린터가 없습니다."
    : task === "stylecopy" && !opts.styleId ? "맞출 서식을 먼저 저장하세요. 새로 쓰기 › 우리 서식으로 맞추기에서 견본 문서로 서식을 저장합니다."
    : "";
  const blocked = blockReason !== "";
  const pickTask = async (t: BatchTaskId) => {
    // 신구대조표는 비교 화면에서 (넣은 파일 앞 두 개를 고치기 전·후로)
    if (t === "compare") { startCompare(usable[0]?.path, usable[1]?.path); return; }
    // 이미 고른 일을 다시 누른 것은 바꾸기가 아니다: 아래에서 결과 카드와 줄의 결과(만든 파일·실패 까닭)를 말없이 지웠다
    if (t === task) return;
    if (!(await dropEdits())) return;
    setTask(t);
    run.reset();
    clearRows();
  };
  const done = Object.values(rows).filter((r) => r.status === "ok").length;
  const failed = Object.values(rows).filter((r) => r.status === "fail").length;

  // 바뀐 값 맞추기: 찾은 바뀔 곳으로 사본을 만들 차례인가. 값을 고쳤으면 다시 찾아야 한다 (앞 값으로 만들면 적은 것과 다르다)
  const found = run.result?.kind === "values" && !run.result.made && JSON.stringify(run.result.changes) === JSON.stringify(filledChanges(opts.changes)) ? run.result : null;
  const toFix = found ? found.results.filter((d) => leftIn(d, skips) > 0 && usable.some((f) => f.path === d.path)) : [];
  const spots = toFix.reduce((n, d) => n + leftIn(d, skips), 0);
  const fixNow = () => {
    // 직접 고쳐야 하는 문서(PDF·워드·엑셀)도 같이 넘긴다: 빼면 만든 뒤의 결과에서 남은 일이 사라진다
    const keep = new Set([...toFix, ...found!.results.filter((d) => !d.found && d.manual.length)].map((d) => d.path));
    const except = toFix.flatMap((d) => d.hits.filter((h) => skips.has(spotKey(d.path, h.at))).map((h) => ({ path: d.path, at: h.at, before: h.before })));
    void start(usable.filter((f) => keep.has(f.path)), "values", undefined, true, { changes: found!.changes, except });
  };

  const pickIn = () => void pickFiles().then((p) => add(p));
  const pickDir = () => void pickFolder().then((d) => { if (d) void add([d]); });
  const clearAll = () => void dropEdits().then((ok) => { if (ok) { refocus.current = 0; setFiles([]); clearRows(); run.reset(); setGatherPrev(""); setLate(0); setCapped(0); setLimit(PAGE); } });
  // 더 보기: 키보드로 누른 사람이 새로 보인 첫 줄부터 이어 가게 그 줄의 첫 단추로 (마지막 더 보기는 단추가 사라져 초점이 본문으로 빠졌다)
  const moreAt = useRef<number | null>(null);
  const showMore = () => { moreAt.current = limit; setLimit((n) => n + PAGE); };
  useEffect(() => {
    const at = moreAt.current;
    moreAt.current = null;
    if (at !== null) fileBox.current?.querySelector(".kd-filetable[data-main]")?.children[at]?.querySelector<HTMLElement>("button")?.focus();
  }, [limit]);
  const showFiles = def.min > 0;
  const ordered = task === "bundle" || task === "join" || task === "imghwpx";
  const plan = resultLine(task, usable.map((f) => f.format), opts);
  const lateNote = task === "collect" && late > 0 && !!gatherPrev && !run.busy;
  const hasResult = !!run.result || !!run.error || lateNote;

  return (
    <div className="kd-screen" hidden={!active}>
      <ScreenHeader title="여러 파일 한꺼번에" sub="파일마다 같은 일을 한 번에 합니다. 원본은 그대로 둡니다." />
      <div className="kd-batch">
        <nav className="kd-tasklist" aria-label="할 일">
          {GROUPS.filter((g) => shown.some((t) => t.group === g)).map((g) => (
            <div key={g} className="mb-3">
              <h2 className="kd-label px-2 pb-1">{g}</h2>
              {shown.filter((t) => t.group === g).map((t) => (
                <button key={t.id} type="button" className="kd-taskitem" data-task={t.id} aria-pressed={task === t.id} disabled={run.busy} onClick={() => void pickTask(t.id)}>
                  <span className="kd-row-title block">{t.title}{t.ai && !ai?.configured && <span className="kd-badge" data-tone="warn">AI 필요</span>}</span>
                  <span className="kd-row-desc block">{t.desc}</span>
                </button>
              ))}
            </div>
          ))}
          {shown.length < TASKS.length && (
            <button type="button" className="kd-link kd-small px-2" onClick={() => setMoreTasks(true)}>
              다른 일 {TASKS.length - shown.length}가지 더 보기
            </button>
          )}
        </nav>

        <div className="kd-batch-col">
          <div ref={mainRef} className="kd-batch-main">
            <WatchPanel active={task === "watch"} onCount={setWatchCount} />
            {task !== "watch" && (
              <>
                {hasResult && (
                  // 한 번 더 하기가 도는 동안 앞 결과는 만질 수 없다: 고친 지출조서 표는 새 결과가 오면 묻지도 않고 새로 그려지고,
                  // "늦게 온 파일 더 넣기"는 돌던 수합 다시 만들기를 말없이 끊었다 (고친 표는 시작할 때 묻는다)
                  <section className="kd-panel kd-batch-result" aria-label="결과" aria-live="polite" aria-busy={run.busy} inert={run.busy}>
                    {lateNote && (
                      <div id="gather-late"><Note tone="info">
                        <p>늦게 온 파일 {num(late)}개를 넣었습니다. 앞서 만든 엑셀({baseName(gatherPrev)})을 다시 만듭니다.</p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <Button size="sm" data-tip="앞서 만든 엑셀을 새 내용으로 덮어씁니다" onClick={() => void start(usable, "collect", { overwrite: true })}>같은 파일 바꾸기</Button>
                          <Button size="sm" variant="secondary" data-tip="앞 엑셀은 두고 이름에 번호를 붙인 새 엑셀을 만듭니다" onClick={() => void start(usable, "collect", { overwrite: false })}>새 파일로 만들기</Button>
                        </div>
                      </Note></div>
                    )}
                    <ErrorLine message={run.error} />
                    {run.result && <BatchResults outcome={run.result} onAddLate={pickIn} onReceiptEdited={onReceiptEdited} skips={skips} onSkip={onSkip} />}
                  </section>
                )}

                {showFiles && (
                  <section ref={fileBox} className="kd-batch-files" data-drop="batch" aria-labelledby="batch-files-t">
                    <div className="kd-block-head">
                      <h2 id="batch-files-t" className="kd-h3 kd-batch-step"><span className="kd-batch-step-n" aria-hidden="true">1</span>파일</h2>
                      {files.length > 0 && (
                        <div className="kd-batch-files-act">
                          <span className="kd-small kd-muted kd-num">파일 {num(files.length)}개{usable.length !== files.length ? ` (이 일에 쓰는 것 ${num(usable.length)}개)` : ""}</span>
                          <button type="button" className="kd-link kd-small kd-hit32" disabled={run.busy} data-tip="목록에서만 뺍니다. 파일은 지우지 않습니다" onClick={clearAll}>모두 빼기</button>
                          <Button ref={pickBtn} size="sm" variant="secondary" disabled={run.busy} onClick={pickIn}><FilePlus2 size={14} /> 파일 추가</Button>
                          <Button size="sm" variant="secondary" disabled={run.busy} data-tip="폴더 안 문서를 모두 넣습니다" onClick={pickDir}><FolderPlus size={14} /> 폴더 추가</Button>
                        </div>
                      )}
                    </div>
                    {skipped > 0 && <p className="kd-small kd-muted py-1">지원하지 않는 파일 {num(skipped)}개는 뺐습니다.</p>}
                    {capped > 0 && <p className="kd-small py-1" role="status">목록은 {num(MAX_LIST)}개까지 담아 {num(capped)}개는 넣지 않았습니다. 지금 목록을 끝낸 뒤 나머지를 넣으세요.</p>}
                    {files.length === 0 ? (
                      <div className="kd-dropzone kd-batch-drop mt-3" data-over={dragTarget === "batch"} data-tip="폴더를 놓으면 안쪽 문서까지 모두 넣습니다">
                        <Layers size={28} className="kd-muted" aria-hidden="true" />
                        <p className="kd-h3">파일·폴더를 끌어다 놓기</p>
                        <div className="kd-batch-drop-btns">
                          <Button ref={pickBtn} onClick={pickIn}><FilePlus2 size={15} /> 파일 고르기</Button>
                          <Button variant="secondary" data-tip="폴더 안 문서를 모두 넣습니다" onClick={pickDir}><FolderPlus size={15} /> 폴더 고르기</Button>
                        </div>
                      </div>
                    ) : ordered ? (
                      <div className="mt-2"><OrderList disabled={run.busy} items={orderItems} notes={orderNotes} onChange={(order) => {
                        // 줄 사이 초점은 목록이 옮긴다. 마지막 줄까지 뺐으면 파일 고르기(·추가)로
                        if (!order.length) refocus.current = 0;
                        setFiles((prev) => [...order.map((p) => prev.find((f) => f.path === p)!), ...prev.filter((f) => !order.includes(f.path) && !accepts(def, f))]);
                      }} /></div>
                    ) : (
                      <>
                        {behind.length > 0 && (
                          <div className="kd-batch-behind">
                            <p id="batch-behind-t" className="kd-label kd-num">아래 목록에서 아직 안 보이는 실패·확인할 파일 {behind.length > PAGE ? `${num(behind.length)}개 가운데 ${num(PAGE)}개` : `${num(behind.length)}개`}</p>
                            <ul className="kd-filetable" aria-labelledby="batch-behind-t">
                              {behindShown.map((f) => <FileRow key={f.path} f={f} s={rows[f.path]} off={!accepts(def, f)} busy={run.busy} act={rowAct} />)}
                            </ul>
                          </div>
                        )}
                        <ul className="kd-filetable" data-main="">
                          {files.slice(0, limit).map((f) => <FileRow key={f.path} f={f} s={rows[f.path]} off={!accepts(def, f)} busy={run.busy} act={rowAct} />)}
                        </ul>
                        {files.length > limit && (
                          <div className="kd-batch-more-rows">
                            <span className="kd-small kd-muted kd-num">{num(files.length)}개 가운데 {num(limit)}개</span>
                            <Button variant="secondary" size="sm" onClick={showMore}>{num(Math.min(PAGE, files.length - limit))}개 더 보기</Button>
                          </div>
                        )}
                      </>
                    )}
                  </section>
                )}

                <section className="kd-panel kd-batch-opts" aria-labelledby="task-t">
                  <div className="min-w-0">
                    <h2 id="task-t" className="kd-h2 kd-batch-step">{showFiles && <span className="kd-batch-step-n" aria-hidden="true">2</span>}{def.title}</h2>
                    <p className="kd-small kd-muted mt-0.5">{def.desc}{def.accepts ? ` (${def.accepts.map((a) => (a === "image" ? "그림" : a.toUpperCase())).join("·")} 파일만)` : ""}</p>
                  </div>
                  {plan && <p className="kd-batch-plan" role="status"><ArrowRight size={16} aria-hidden="true" />{plan}</p>}
                  <div onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && (e.target as HTMLElement).dataset.runOnEnter !== undefined && !blocked && !run.busy) void start(); }}>
                    <TaskOptions task={task} opts={opts} set={(p) => setOpts((o) => ({ ...o, ...p }))} formats={usable.map((f) => f.format)} paths={orderItems}
                      onPdfWork={usable.length ? () => startPdf({ paths: usable.map((f) => f.path) }) : undefined} />
                  </div>
                </section>
              </>
            )}
          </div>

          {task !== "watch" && (
            <div className="kd-batch-go" role="group" aria-label="시작">
              {run.busy ? (
                <div className="kd-batch-go-work"><Working label={`${def.title}: 진행 중`} progress={run.progress} onCancel={run.cancel} /></div>
              ) : (
                <>
                  <div className="kd-batch-go-msg">
                    {blocked ? (
                      <>
                        <p id="task-block" className="kd-small kd-muted">{blockReason}</p>
                        {needAi && <Button size="sm" variant="secondary" onClick={() => openSettings("set-ai")}><Sparkles size={13} /> AI 켜기</Button>}
                      </>
                    ) : (done > 0 || failed > 0) && (!run.result || run.error) ? (
                      <p className="kd-small kd-num">완료 {num(done)} · 실패 {num(failed)}</p>
                    ) : run.result && run.error ? (
                      <p className="kd-small kd-muted">{run.error === "멈췄습니다" ? "이번에는 멈췄습니다." : "이번에는 끝내지 못했습니다."} 위 결과는 앞서 한 것입니다.</p>
                    ) : found ? (
                      <p className="kd-small kd-muted">{spots ? `문서 ${num(toFix.length)}개를 고칩니다. 원본은 그대로 둡니다.` : found.results.some((d) => d.found) ? "바꿀 곳을 하나 이상 체크하세요." : "옛 값을 확인하고 다시 찾으세요."}</p>
                    ) : run.result?.kind === "values" && !run.result.made ? (
                      <p className="kd-small kd-muted">값을 고쳤습니다. 바뀔 곳을 다시 찾으세요.</p>
                    ) : run.result ? (
                      <p className="kd-small kd-muted">완료. 결과는 위에 있습니다.</p>
                    ) : (
                      <p className="kd-small kd-muted">{def.title}{usable.length ? ` · 파일 ${num(usable.length)}개` : ""}</p>
                    )}
                  </div>
                  {found && !run.error && found.results.some((d) => d.found) ? (
                    <>
                      <Button size="lg" variant="secondary" disabled={blocked} data-tip="지금 값으로 바뀔 곳을 다시 찾습니다" onClick={() => void start()}><RotateCcw size={15} /> 다시 찾기</Button>
                      <Button size="lg" disabled={blocked || !spots} data-tip="체크한 곳만 바꾼 새 파일을 만듭니다. 원본은 그대로 둡니다" onClick={fixNow}><Play size={15} /> 고친 사본 만들기 ({num(spots)}곳)</Button>
                    </>
                  ) : task === "values" ? (
                    <Button size="lg" disabled={blocked} data-tip="문서마다 바뀔 곳을 먼저 보여 줍니다. 아직 파일은 만들지 않습니다" onClick={() => void start()} aria-describedby={blocked ? "task-block" : undefined}>
                      <Play size={15} /> 바뀔 곳 보기{usable.length ? ` (${num(usable.length)}개)` : ""}
                    </Button>
                  ) : run.result?.kind === "gather" && run.result.result.output_path ? (
                    // 수합이 끝나면 다음 할 일은 엑셀 보기 — 한 번 더 하기는 보조로
                    <>
                      <Button size="lg" variant="secondary" disabled={blocked} data-tip="같은 파일과 지금 설정으로 한 번 더 합니다" onClick={() => void start()}>
                        <RotateCcw size={15} /> 한 번 더 하기
                      </Button>
                      <Button size="lg" onClick={() => { const out = (run.result as { result: { output_path: string } }).result.output_path; void rpc("open_file", { path: out }).catch((err) => toast(errorText(err), "error")); }}>
                        <ExternalLink size={15} /> 엑셀 열기
                      </Button>
                    </>
                  ) : run.result ? (
                    <Button size="lg" disabled={blocked} data-tip="같은 파일과 지금 설정으로 한 번 더 합니다" onClick={() => void start()}>
                      <RotateCcw size={15} /> 한 번 더 하기
                    </Button>
                  ) : (
                    <Button size="lg" disabled={blocked} data-tip="넣은 파일마다 고른 일을 합니다. 원본 파일은 바꾸지 않습니다" onClick={() => void start()} aria-describedby={blocked ? "task-block" : undefined}>
                      <Play size={15} /> 시작{usable.length ? ` (${num(usable.length)}개)` : ""}
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {dialog === "merge" && (
        <MergeOrderDialog files={usable.map(toImported)} uniformType={(() => {
          const t = usable.map((f) => (f.format === "hwp" ? "hwpx" : f.format));
          return t.every((x) => x === t[0]) && ["hwpx", "docx", "xlsx", "pdf"].includes(t[0]) ? t[0] : null;
        })()} outputDir={opts.outDir || settings?.convert.output_dir || ""}
          outputSource={opts.outDir ? "이 화면에서 고른 폴더" : settings?.convert.output_dir ? "설정의 저장 위치" : undefined} onConfirm={runMerge} onCancel={() => setDialog("")} />
      )}
      {askDialog}
    </div>
  );
}

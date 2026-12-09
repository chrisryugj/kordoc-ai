/**
 * DocEditor — 클릭-편집 작업대 (KorDoc Studio Phase C).
 *
 * rhwp SVG 미리보기에서 문단/표 셀을 클릭해 텍스트를 바로 수정한다.
 * 사이드카 edit_* 세션(kordoc HwpxSession) 경유 — 원본 바이트 보존 패치.
 *
 * - capability 잠금 시각화: 편집 불가 블록은 흐리게 + 클릭 시 사유 토스트
 * - undo/redo: 사이드카 바이트 스냅샷 (Ctrl+Z / Ctrl+Y)
 * - 30초 자동저장: 변경 후 30초 뒤 `{원본명}_편집.hwpx`로 저장
 *
 * v1 제약: 텍스트가 있는 문단/셀만 클릭 대상 (빈 셀 채우기는 FillWizard 담당),
 * 페이지 경계에 걸린 문단은 시퀀스 매칭 실패로 클릭 불가할 수 있음.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  X, SquarePen, Undo2, Redo2, Save, Lock, Loader2, AlertTriangle,
  ChevronLeft, ChevronRight, FolderOpen,
} from "lucide-react";
import { Button } from "../ui/Button";
import { useDialogKeys } from "../ui/useDialogKeys";
import { useAsk } from "../ui/useAsk";
import { b64ToBytes } from "../../lib/rhwp";
import { KordocPreview, type PageEngine } from "../../lib/kordoc-preview";
import { annotateBlocks, type BlockAnnotation } from "../../lib/svg-annotate";
import type { ImportedFile } from "../../types/pipeline";
import { joinPath } from "../../lib/format";
import { onQuitGuard } from "../../lib/quit";
import { errorText } from "../../lib/rpc";

/** 엔진 edit_save 가 바깥에서 고친 파일을 덮지 않고 멈춘 오류 (EDIT_CHANGED_OUTSIDE) */
const OUTSIDE = /다른 프로그램에서 고쳐 저장한 파일/;

// ── 사이드카 응답 타입 (node-sidecar/src/core/edit과 동기) ──

interface EditCellView {
  text: string;
  rowSpan: number;
  colSpan: number;
}

interface EditBlockView {
  index: number;
  type: string;
  text?: string;
  level?: number;
  table?: { rows: number; cols: number; cells: Array<Array<EditCellView | null>> };
}

interface CellCapability {
  editable: boolean;
  reason?: string;
}

interface BlockCapabilityInfo {
  capability: "text" | "cell-text" | "locked";
  reason?: string;
  cells?: CellCapability[][];
}

interface EditStateRes {
  success: boolean;
  session_id: string;
  blocks: EditBlockView[];
  capabilities: BlockCapabilityInfo[];
  can_undo: boolean;
  can_redo: boolean;
  doc_b64?: string;
  error?: string;
}

interface EditPatchRes extends EditStateRes {
  applied: number;
  skipped: Array<{ reason: string; detail?: string }>;
}

/** 열린 인라인 편집기 상태 — 미리보기 위 팝오버 */
interface EditingState {
  block: number;
  cell?: { row: number; col: number };
  value: string;
  /** 미리보기 컨테이너 기준 좌표 */
  x: number;
  y: number;
}

interface DocEditorProps {
  file: ImportedFile;
  sidecarCall: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  outputDir: string;
  showToast: (msg: string, type: "success" | "error" | "info" | "loading") => void;
  onClose: () => void;
  onOpenFolder: (path: string) => void;
}

export function DocEditor({ file, sidecarCall, outputDir, showToast, onClose, onOpenFolder }: DocEditorProps) {
  // ── 세션/문서 상태 ──
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [blocks, setBlocks] = useState<EditBlockView[]>([]);
  const [caps, setCaps] = useState<BlockCapabilityInfo[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [busy, setBusy] = useState<"" | "patch" | "undo" | "redo" | "save">("");
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);

  // ── 미리보기 상태 ──
  const docB64Ref = useRef<string | null>(null);
  // 쪽 미리보기(kordoc 조판, 엔진이 짜 둔 쪽 SVG) 하나를 계속 쓴다 — 조판은 엔진 작업자에서 (화면이 멈추지 않게)
  const rhwpRef = useRef<PageEngine | null>(null);
  const rhwpReady = useRef(false);   // 지금 문서가 일꾼에 열려 있다
  // 창을 닫았다: 늦게 온 답(고치기·되돌리기)이 일꾼을 새로 만들면 끄는 곳이 없다
  const closed = useRef(false);
  useEffect(() => { closed.current = false; return () => { closed.current = true; }; }, []);
  const [wasmOk, setWasmOk] = useState<boolean | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(0);
  const [docVersion, setDocVersion] = useState(0);
  /** 그린 쪽 SVG(주석 표시 전). 표시는 아래 svg 에서 입힌다 — 그리기가 주석에 매이면 블록이 바뀔 때마다 옛 문서로 한 번 더 그렸다 */
  const [rawSvg, setSvg] = useState("");
  const [renderError, setRenderError] = useState("");
  const previewRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [hoverKey, setHoverKey] = useState("");
  const [showLocks, setShowLocks] = useState(false);

  /** 이 편집에서 처음 저장할 때 정한 파일 — 그 뒤 저장(자동 포함)은 같은 파일에 */
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const savePath = useMemo(() => {
    const stem = file.name.replace(/\.[^.]+$/, "");
    const dir = outputDir || file.path.replace(/[\\/][^\\/]+$/, "");
    return joinPath(dir, `${stem}_편집.hwpx`);
  }, [file, outputDir]);

  // ── 어노테이션 목록 — 텍스트 있는 문단/셀만 클릭 대상 ──
  const annotations = useMemo<BlockAnnotation[]>(() => {
    const out: BlockAnnotation[] = [];
    for (const b of blocks) {
      const cap = caps[b.index];
      if (!cap) continue;
      if ((b.type === "paragraph" || b.type === "heading") && b.text?.trim()) {
        out.push({ block: b.index, text: b.text, locked: cap.capability !== "text" });
      } else if (b.type === "table" && b.table) {
        for (let r = 0; r < b.table.rows; r++) {
          for (let c = 0; c < b.table.cols; c++) {
            const cell = b.table.cells[r]?.[c];
            if (!cell?.text.trim()) continue;
            const editable = cap.capability === "cell-text" && cap.cells?.[r]?.[c]?.editable === true;
            out.push({ block: b.index, cell: { row: r, col: c }, text: cell.text, locked: !editable });
          }
        }
      }
    }
    return out;
  }, [blocks, caps]);

  // ── 렌더 (프론트 WASM 우선, 실패 시 사이드카 render_preview) ──
  const renderPage = useCallback(async (pageNum: number) => {
    if (closed.current) return;
    setRenderError("");
    try {
      if (rhwpReady.current && rhwpRef.current) {
        setSvg(await (await rhwpRef.current.render(pageNum)).text());
        return;
      }
      if (!docB64Ref.current) return;
      const res = await sidecarCall("render_preview", { doc_b64: docB64Ref.current, pages: [pageNum] }) as
        { success: boolean; page_count: number; pages: Array<{ page: number; svg: string }> };
      if (res.success && res.pages[0]) {
        setPageCount(res.page_count);
        setSvg(res.pages[0].svg);
      }
    } catch (e) {
      setRenderError(`미리보기를 그리지 못했습니다: ${errorText(e)}`);
    }
  }, [sidecarCall]);

  const svg = useMemo(() => (rawSvg ? annotateBlocks(rawSvg, annotations) : ""), [rawSvg, annotations]);
  // React 19 는 dangerouslySetInnerHTML 객체가 바뀌면 글이 같아도 쪽 그림을 통째로 다시 넣는다: 다시 그릴 때마다(마우스를 올림·저장 상태)
  // 초점이 간 고칠 자리와 잠금 표시가 사라졌다. 쪽 그림이 바뀔 때만 새 객체로
  const previewHtml = useMemo(() => ({ __html: svg }), [svg]);

  /** 새 문서 바이트로 미리보기 교체. 일꾼이 제때(8초) 못 열면 사이드카 렌더로 */
  const loadPreviewDoc = useCallback(async (b64: string) => {
    if (closed.current) return;
    docB64Ref.current = b64;
    // 일꾼은 받은 차례대로 일한다: 여는 사이 들어온 그리기 요청도 새 문서로 그린다
    rhwpRef.current ??= new KordocPreview();
    try {
      const meta = await rhwpRef.current.open(b64ToBytes(b64));
      rhwpReady.current = true;
      setPageCount(meta.pageCount);
      setWasmOk(true);
    } catch (e) {
      // 새 열기가 덮은 앞 열기의 거절("미리보기를 닫았습니다")은 지금 문서와 상관없다: 대체 렌더로 넘기지 않는다
      if (docB64Ref.current !== b64) return;
      console.warn("[DocEditor] rhwp 문서 열기 실패 — 사이드카 폴백:", e);
      rhwpReady.current = false;
      setWasmOk(false);
    }
    setDocVersion((v) => v + 1);
  }, []);

  /** edit_* 응답 공통 반영 */
  const applyState = useCallback(async (res: EditStateRes) => {
    setBlocks(res.blocks);
    setCaps(res.capabilities);
    setCanUndo(res.can_undo);
    setCanRedo(res.can_redo);
    if (res.doc_b64) await loadPreviewDoc(res.doc_b64);
  }, [loadPreviewDoc]);

  // ── 초기 로드: edit_open ──
  useEffect(() => {
    let cancelled = false;
    let openedId = "";
    (async () => {
      try {
        const res = await sidecarCall("edit_open", { input_path: file.path }) as EditStateRes;
        // 여는 사이 창을 닫았으면 엔진 세션도 닫는다 (닫을 때는 세션 번호를 몰라 못 닫았다)
        if (cancelled) { if (res.session_id) void sidecarCall("edit_close", { session_id: res.session_id }).catch(() => {}); return; }
        if (!res.success) { setLoadError(res.error || "문서를 열지 못했습니다"); return; }
        openedId = res.session_id;
        setSessionId(res.session_id);
        await applyState(res);
      } catch (e) {
        if (!cancelled) setLoadError(errorText(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (openedId) void sidecarCall("edit_close", { session_id: openedId }).catch(() => {});
      rhwpRef.current?.dispose();
      rhwpRef.current = null;
      rhwpReady.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.path]);

  // 페이지/문서/어노테이션 변경 시 렌더
  useEffect(() => {
    if (!loading) void renderPage(page);
  }, [page, docVersion, loading, renderPage]);

  // ── 저장 (수동 + 30초 자동) ──
  /** 저장 중인 약속 — 자동 저장 도중 닫기·종료가 또 저장하면 첫 저장이 둘 다 새 이름을 받아 파일이 둘 생긴다 */
  const saving = useRef<Promise<string | null> | null>(null);
  /** 닫으려는데 저장이 실패했다 — 버리고 닫을 길을 보인다 */
  const [closeFailed, setCloseFailed] = useState(false);
  /** 저장한 파일을 바깥에서 고쳐 저장했다: 자동 저장을 멈추고, 직접 저장할 때 묻는다 */
  const [outsideChanged, setOutsideChanged] = useState(false);
  const { ask, dialog } = useAsk();
  /** 고친 횟수 — 저장하는 사이 또 고쳤으면 그 저장으로 "저장됨"이 되지 않게 (그 고침은 파일에 안 들어갔을 수 있다) */
  const edits = useRef(0);
  const doSave = useCallback((auto: boolean): Promise<string | null> => {
    if (saving.current) return saving.current;
    const p = saveOnce(auto).finally(() => { saving.current = null; });
    saving.current = p;
    return p;
    // saveOnce 는 아래에서 같은 deps 로 만든다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, savePath, savedPath]);
  const saveOnce = async (auto: boolean): Promise<string | null> => {
    if (!sessionId) return null;
    setBusy("save");
    const at = edits.current;
    try {
      // 처음 저장은 지난번 편집본을 덮지 않게 새 이름을 받는다
      const save = (extra: { force?: boolean; fresh?: boolean } = {}) => sidecarCall("edit_save", {
        session_id: sessionId, output_path: extra.fresh ? savePath : savedPath ?? savePath, fresh: extra.fresh ?? !savedPath, ...(extra.force ? { force: true } : {}),
      }) as Promise<{ output_path: string; backup_path?: string }>;
      let r: { output_path: string; backup_path?: string };
      try {
        r = await save();
      } catch (e) {
        if (!OUTSIDE.test(errorText(e))) throw e;
        // 저장한 파일을 그사이 한/글 등에서 고쳐 저장했다: 자동 저장은 멈추고 알리기만, 직접 저장이면 어떻게 할지 묻는다
        setOutsideChanged(true);
        if (auto) { showToast("저장한 파일을 다른 프로그램에서 고쳐 저장했습니다. 자동 저장을 멈췄습니다. 저장을 누르면 어떻게 할지 고를 수 있습니다.", "info"); return null; }
        const a = await ask({
          title: "다른 프로그램에서 고친 파일",
          body: <p className="kd-text" style={{ overflowWrap: "anywhere" }}>{savedPath ?? savePath} 을(를) 여기서 저장한 뒤 다른 프로그램에서 고쳐 저장했습니다. 덮어쓰면 그쪽에서 고친 판은 백업 파일로만 남습니다. 둘 다 남기려면 새 이름으로 저장하세요.</p>,
          choices: [{ id: "cancel", label: "취소", variant: "ghost" }, { id: "overwrite", label: "덮어쓰기", variant: "secondary" }, { id: "fresh", label: "새 이름으로 저장" }],
        });
        if (a === "cancel") return null;
        r = await save(a === "overwrite" ? { force: true } : { fresh: true });
      }
      setOutsideChanged(false);
      setSavedPath(r.output_path);
      if (edits.current === at) setDirty(false);
      setSavedAt(new Date());
      if (r.backup_path) showToast(`덮어쓰기 전 파일을 ${r.backup_path} 로 남겼습니다`, "info");
      if (!auto) showToast(`저장했습니다: ${r.output_path}`, "success");
      return r.output_path;
    } catch (e) {
      showToast(`저장하지 못했습니다. ${errorText(e)} 다른 폴더를 고르거나 파일을 연 프로그램을 닫고 다시 저장하세요.`, "error");
      return null;
    } finally {
      setBusy("");
    }
  };

  // 변경 후 30초 뒤 자동저장 — dirty가 유지되는 동안 1회 (저장하는 사이 또 고쳐 dirty 가 남았으면 그 저장 뒤 다시 잰다)
  useEffect(() => {
    if (!dirty || outsideChanged) return;
    const t = setTimeout(() => void doSave(true), 30_000);
    return () => clearTimeout(t);
  }, [dirty, doSave, savedAt, outsideChanged]);

  // ── 패치/undo/redo ──
  const doPatch = useCallback(async () => {
    if (!editing || !sessionId) return;
    setBusy("patch");
    try {
      const edit = editing.cell
        ? { blockIndex: editing.block, cells: [{ row: editing.cell.row, col: editing.cell.col, text: editing.value }] }
        : { blockIndex: editing.block, newText: editing.value };
      const res = await sidecarCall("edit_patch", { session_id: sessionId, edits: [edit] }) as EditPatchRes;
      if (!res.success) {
        showToast(res.error || "고친 내용을 넣지 못했습니다", "error");
        return;
      }
      if (res.applied === 0) {
        const why = res.skipped[0]?.reason;
        showToast(why ? `넣지 못했습니다: ${why}` : "바뀐 곳이 없습니다", why ? "error" : "info");
      } else {
        edits.current++;
        setDirty(true);
      }
      await applyState(res);
      setEditing(null);
    } catch (e) {
      showToast(`고치지 못했습니다: ${errorText(e)}`, "error");
    } finally {
      setBusy("");
    }
  }, [editing, sessionId, sidecarCall, showToast, applyState]);

  const doHistory = useCallback(async (kind: "undo" | "redo") => {
    if (!sessionId) return;
    setBusy(kind);
    setEditing(null);
    try {
      const res = await sidecarCall(`edit_${kind}`, { session_id: sessionId }) as EditStateRes;
      if (!res.success) { showToast(res.error || (kind === "undo" ? "되돌리지 못했습니다" : "다시 실행하지 못했습니다"), "error"); return; }
      edits.current++;
      setDirty(true);
      await applyState(res);
    } catch (e) {
      showToast(`${kind === "undo" ? "되돌리지" : "다시 실행하지"} 못했습니다: ${errorText(e)}`, "error");
    } finally {
      setBusy("");
    }
  }, [sessionId, sidecarCall, showToast, applyState]);

  // 트레이 "완전 종료" 전: 고친 것이 있으면 저장부터 (실패하면 끄지 않는다)
  useEffect(() => onQuitGuard(async () => !dirty || !sessionId || !!(await doSave(true))), [dirty, sessionId, doSave]);

  // ── 닫기: 미저장 변경은 저장 후 종료 ──
  const handleClose = useCallback(async () => {
    if (dirty && sessionId) {
      // 저장에 실패하면 닫지 않는다 (고친 것이 사라지지 않게)
      const out = await doSave(true);
      if (!out) { setCloseFailed(true); return; }
      showToast(`고친 내용을 저장했습니다: ${out}`, "info");
    }
    onClose();
  }, [dirty, sessionId, doSave, showToast, onClose]);

  // ── 대화상자: Esc 닫기(고치던 칸이 열려 있으면 그 칸만 닫는다) · Tab 은 안에서만 · 연 단추로 포커스 되돌리기 ──
  const titleId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  useDialogKeys(boxRef, true, editing ? undefined : () => void handleClose());
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    boxRef.current?.focus();
    return () => prev?.focus();
  }, []);

  // ── 키보드: Ctrl+Z / Ctrl+Y / Ctrl+S, Esc ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { if (!e.isComposing) setEditing(null); return; }
      // 맥은 ⌘ (Ctrl 만 보면 ⌘Z 가 메뉴의 빈 되돌리기로 가서 아무 일도 없었다)
      if (!(e.ctrlKey || e.metaKey) || busy !== "") return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey && canUndo && !editing) { e.preventDefault(); void doHistory("undo"); }
      else if ((k === "y" || (k === "z" && e.shiftKey)) && canRedo && !editing) { e.preventDefault(); void doHistory("redo"); }
      else if (k === "s") { e.preventDefault(); void doSave(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, canUndo, canRedo, editing, doHistory, doSave]);

  // ── 미리보기 클릭·키 → 인라인 편집기 ──
  /** 고치는 칸을 닫으면 초점을 돌려줄 자리 (키보드로 연 사람이 처음부터 다시 Tab 하지 않게). 고친 뒤 쪽을 다시 그려도 같은 자리로 */
  const returnTo = useRef<string | null>(null);
  /** 그 자리(문단·표 칸)의 글 조각을 열어 고치는 칸을 띄운다. x·y 는 화면 좌표 (누른 곳, 키면 그 글 아래) */
  const openAt = useCallback((target: Element, clientX: number, clientY: number) => {
    const blockIndex = parseInt(target.getAttribute("data-kd-block") ?? "", 10);
    if (Number.isNaN(blockIndex)) return;
    const cap = caps[blockIndex];
    const block = blocks.find((b) => b.index === blockIndex);
    if (!cap || !block) return;

    const cellAttr = target.getAttribute("data-kd-cell");
    const cell = cellAttr ? { row: parseInt(cellAttr.split(",")[0], 10), col: parseInt(cellAttr.split(",")[1], 10) } : undefined;

    // 잠금 사유 안내
    if (cell) {
      const cc = cap.cells?.[cell.row]?.[cell.col];
      if (cap.capability !== "cell-text" || !cc?.editable) {
        showToast(`여기는 고칠 수 없습니다: ${cc?.reason || cap.reason || "지원하지 않는 영역"}. 한글 편집기로 열어 고치세요.`, "info");
        return;
      }
    } else if (cap.capability !== "text") {
      showToast(`여기는 고칠 수 없습니다: ${cap.reason || "지원하지 않는 영역"}. 한글 편집기로 열어 고치세요.`, "info");
      return;
    }

    // 팝오버 좌표 — 미리보기 컨테이너 기준
    const root = previewRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const x = Math.min(clientX - rect.left + root.scrollLeft, root.scrollWidth - 360);
    const y = clientY - rect.top + root.scrollTop + 14;

    const value = cell ? (block.table?.cells[cell.row]?.[cell.col]?.text ?? "") : (block.text ?? "");
    returnTo.current = `[data-kd-block="${blockIndex}"]${cellAttr ? `[data-kd-cell="${cellAttr}"]` : ":not([data-kd-cell])"}[tabindex="0"]`;
    setEditing({ block: blockIndex, cell, value, x: Math.max(8, x), y });
  }, [blocks, caps, showToast]);

  const handlePreviewClick = useCallback((e: React.MouseEvent) => {
    const target = (e.target as Element).closest?.("[data-kd-block]");
    if (!target) { setEditing(null); return; }
    openAt(target, e.clientX, e.clientY);
  }, [openAt]);

  // 키보드: 고칠 자리(문단·표 칸의 첫 조각, svg-annotate 가 tabindex 를 단다)에서 Enter·Space 로 연다
  const handlePreviewKey = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const target = (e.target as Element).closest?.("[data-kd-block]");
    if (!target) return;
    e.preventDefault();
    const r = target.getBoundingClientRect();
    openAt(target, r.left, r.bottom);
  }, [openAt]);

  // 고치는 칸이 닫혀 초점이 갈 곳을 잃었으면(본문·대화상자 자체) 연 자리로 돌려준다. 다른 곳으로 옮긴 초점은 두고 기억을 버린다
  useEffect(() => {
    if (editing || !returnTo.current) return;
    const a = document.activeElement;
    if (a && a !== document.body && a !== boxRef.current && !a.matches(returnTo.current)) { returnTo.current = null; return; }
    if (a?.matches(returnTo.current)) return;
    previewRef.current?.querySelector<SVGElement>(returnTo.current)?.focus();
  }, [editing, svg]);

  // hover 하이라이트: 같은 편집 단위(블록 또는 셀)의 모든 글자. 키보드 초점이 간 자리도 같은 색으로 보인다
  const handlePreviewMove = useCallback((e: React.MouseEvent | React.FocusEvent) => {
    const target = (e.target as Element).closest?.("[data-kd-block]");
    if (!target) { setHoverKey(""); return; }
    const key = `${target.getAttribute("data-kd-block")}${target.getAttribute("data-kd-cell") ? ":" + target.getAttribute("data-kd-cell") : ""}`;
    setHoverKey(key);
  }, []);

  useEffect(() => {
    const root = previewRef.current;
    if (!root) return;
    root.querySelectorAll<SVGTextElement>("text[data-kd-block]").forEach((el) => {
      const key = `${el.getAttribute("data-kd-block")}${el.getAttribute("data-kd-cell") ? ":" + el.getAttribute("data-kd-cell") : ""}`;
      const hit = key === hoverKey && !el.hasAttribute("data-kd-locked");
      el.style.fill = hit ? "var(--color-accent)" : "";
    });
  }, [hoverKey, svg]);

  // 잠금 시각화 — 편집 가능: 밑줄 점선, 잠금: 흐리게
  useEffect(() => {
    const root = previewRef.current;
    if (!root) return;
    root.querySelectorAll<SVGTextElement>("text[data-kd-locked]").forEach((el) => {
      el.style.opacity = showLocks ? "0.4" : "";
    });
    root.querySelectorAll<SVGTextElement>("text[data-kd-block]:not([data-kd-locked])").forEach((el) => {
      el.style.textDecoration = showLocks ? "underline dotted" : "";
    });
  }, [showLocks, svg]);

  const editableCount = useMemo(() => annotations.filter((a) => !a.locked).length, [annotations]);

  // ── 렌더 ──
  return (
    <div ref={boxRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex flex-col outline-none" style={{ backgroundColor: "var(--color-bg-primary)" }}>
      {/* 헤더 + 툴바 */}
      <div className="flex items-center gap-3 px-5 py-3 shrink-0" style={{ borderBottom: "1px solid var(--color-border)" }}>
        <div className="w-8 h-8 rounded-md flex items-center justify-center" style={{ backgroundColor: "var(--color-accent-subtle)", color: "var(--color-accent)" }}>
          <SquarePen size={16} />
        </div>
        <div className="flex-1 min-w-0">
          <h2 id={titleId} className="kd-h3 truncate">문서 편집: {file.name}</h2>
          <p className="kd-small kd-muted">
            미리보기에서 문단이나 표 칸을 눌러 고칩니다 · 원본 서식은 그대로
            {wasmOk === false && " · 미리보기는 문서 엔진이 그린 그림입니다"}
          </p>
        </div>

        {closeFailed && (
          <span className="flex items-center gap-2 shrink-0" role="alert">
            <span className="kd-small" style={{ color: "var(--color-error)" }}>저장하지 못해 닫지 않았습니다</span>
            <button type="button" className="kd-link kd-small" onClick={onClose}>고친 것 버리고 닫기</button>
            <button type="button" className="kd-link kd-small" onClick={() => setCloseFailed(false)}>계속 고치기</button>
          </span>
        )}

        {/* 저장 상태 */}
        <span className="kd-small shrink-0" style={{ color: dirty ? "var(--color-warning)" : "var(--color-text-muted)" }}>
          {busy === "save" ? "저장하는 중" : dirty ? "● 저장 안 됨 (30초 후 자동 저장)" : savedAt ? `저장됨 ${savedAt.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}` : ""}
        </span>

        <div className="flex items-center gap-1 shrink-0">
          <button type="button" onClick={() => void doHistory("undo")} disabled={!canUndo || busy !== ""} className="kd-icon-btn" aria-label="되돌리기 (Ctrl+Z)" title="되돌리기 (Ctrl+Z)">
            <Undo2 size={15} />
          </button>
          <button type="button" onClick={() => void doHistory("redo")} disabled={!canRedo || busy !== ""} className="kd-icon-btn" aria-label="다시 실행 (Ctrl+Shift+Z)" title="다시 실행 (Ctrl+Shift+Z)">
            <Redo2 size={15} />
          </button>
          <button
            onClick={() => setShowLocks((v) => !v)}
            className="p-1.5 rounded-md hover-bg-tertiary"
            aria-label="고칠 수 있는 곳 표시"
            title="고칠 수 있는 곳 표시: 고칠 수 있으면 밑줄, 못 고치면 흐리게"
            style={showLocks ? { backgroundColor: "var(--color-bg-tertiary)" } : undefined}
          >
            <Lock size={15} style={{ color: showLocks ? "var(--color-accent)" : "var(--color-text-secondary)" }} />
          </button>
          <Button size="sm" onClick={() => void doSave(false)} disabled={busy !== "" || !sessionId}>
            <span className="flex items-center gap-1.5">
              {busy === "save" ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} 저장
            </span>
          </Button>
          {savedAt && (
            <button onClick={() => onOpenFolder(savedPath ?? savePath)} className="p-1.5 rounded-md hover-bg-tertiary" aria-label="저장 위치 열기" title="저장 위치 열기">
              <FolderOpen size={15} />
            </button>
          )}
        </div>
        <button onClick={() => void handleClose()} type="button" className="kd-icon-btn" aria-label="닫기">
          <X size={16} style={{ color: "var(--color-text-muted)" }} />
        </button>
      </div>

      {loading ? (
        <div className="flex-1 flex items-center justify-center gap-2" style={{ color: "var(--color-text-muted)" }}>
          <Loader2 size={18} className="animate-spin" /> <span className="kd-text">문서를 읽는 중</span>
        </div>
      ) : loadError ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 px-8 text-center">
          <AlertTriangle size={28} style={{ color: "var(--color-warning)" }} />
          <p className="kd-text">{loadError}</p>
          <Button variant="secondary" size="sm" onClick={onClose}>닫기</Button>
        </div>
      ) : (
        <div className="flex-1 flex flex-col overflow-hidden" style={{ backgroundColor: "var(--color-bg-secondary)" }}>
          {/* 페이지 내비 + 편집 가능 카운트 */}
          <div className="flex items-center justify-center gap-3 py-2 shrink-0">
            <button onClick={() => { setEditing(null); setPage((p) => Math.max(0, p - 1)); }} disabled={page === 0} className="kd-icon-btn" aria-label="앞 쪽">
              <ChevronLeft size={15} />
            </button>
            <span className="kd-small kd-muted kd-num">
              {pageCount > 0 ? `${page + 1} / ${pageCount}` : "쪽 읽는 중"}
            </span>
            <button onClick={() => { setEditing(null); setPage((p) => Math.min(pageCount - 1, p + 1)); }} disabled={page >= pageCount - 1} className="kd-icon-btn" aria-label="다음 쪽">
              <ChevronRight size={15} />
            </button>
            <span className="kd-small kd-muted kd-num">
              편집 가능 {editableCount}곳
            </span>
          </div>

          {/* 미리보기 + 인라인 편집 팝오버 */}
          <div
            ref={previewRef}
            className="kd-editor relative flex-1 overflow-auto px-6 pb-6"
            onClick={handlePreviewClick}
            onKeyDown={handlePreviewKey}
            onMouseMove={handlePreviewMove}
            onFocus={handlePreviewMove}
            onMouseLeave={() => setHoverKey("")}
            onBlur={() => setHoverKey("")}
          >
            {renderError ? (
              <p className="kd-small text-center mt-8" style={{ color: "var(--color-error)" }}>{renderError}</p>
            ) : svg ? (
              <div
                className="kd-preview mx-auto rounded shadow-lg"
                style={{ maxWidth: 900, backgroundColor: "var(--color-paper)" }}
                // rhwp WASM이 생성한 SVG (로컬 신뢰 소스) — 블록 어노테이션만 후처리
                dangerouslySetInnerHTML={previewHtml}
              />
            ) : (
              <div className="flex items-center justify-center gap-2 mt-12" style={{ color: "var(--color-text-muted)" }}>
                <Loader2 size={16} className="animate-spin" /> <span className="kd-small">그리는 중</span>
              </div>
            )}

            {editing && (
              <div
                className="absolute z-10 rounded-lg p-3 shadow-xl"
                style={{ left: editing.x, top: editing.y, width: 360, backgroundColor: "var(--color-bg-primary)", border: "1px solid var(--color-border)" }}
                onClick={(e) => e.stopPropagation()}
              >
                <p className="kd-label mb-1.5">
                  {editing.cell ? `표 칸 (${editing.cell.row + 1}행 ${editing.cell.col + 1}열)` : "문단"} 고치기
                </p>
                <textarea
                  autoFocus
                  value={editing.value}
                  rows={Math.min(6, Math.max(2, editing.value.split("\n").length))}
                  className="kd-textarea w-full resize-y"
                  onChange={(e) => setEditing((s) => (s ? { ...s, value: e.target.value } : s))}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // 한글 조합 중 Enter 는 글자 확정이다
                    // 적용하는 동안 Enter 를 또 누르면 같은 고치기가 두 번 갔다 (적용 단추는 막혀 있어도 키는 열려 있었다)
                    if (busy !== "" && e.key === "Enter") { e.preventDefault(); return; }
                    if (e.key === "Enter" && !e.shiftKey && !editing.cell) { e.preventDefault(); void doPatch(); }
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void doPatch(); }
                  }}
                />
                <div className="flex items-center justify-between mt-2">
                  <span className="kd-small kd-muted">
                    {editing.cell ? "Ctrl+Enter 적용" : "Enter 적용"} · Esc 취소
                  </span>
                  <div className="flex gap-1.5">
                    <Button variant="secondary" size="sm" onClick={() => setEditing(null)} disabled={busy === "patch"}>취소</Button>
                    <Button size="sm" onClick={() => void doPatch()} disabled={busy === "patch"}>
                      <span className="flex items-center gap-1">
                        {busy === "patch" && <Loader2 size={12} className="animate-spin" />} 적용
                      </span>
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {dialog}
    </div>
  );
}

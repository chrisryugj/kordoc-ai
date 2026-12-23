/**
 * 문서 클릭-편집 세션 (KorDoc Studio Phase C) — kordoc v3.1 HwpxSession 연동.
 *
 * Phase B의 patch_blocks(stateless)와 달리 사이드카가 세션을 유지한다:
 * - capability 사전 판정 → 프론트 잠금 시각화의 단일 진실 소스
 * - undo/redo: 패치 전 바이트 스냅샷 스택 (세션은 새 바이트로 재구축)
 * - 자동저장: 프론트 타이머가 edit_save 호출 (사이드카는 상태만 보관)
 *
 * 제약: HWPX 전용 (HwpxSession과 동일). 세션 수/undo 깊이 상한으로 메모리 가드.
 */

import { access, readFile, mkdir, rm } from 'node:fs/promises';
import { constants, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { HwpxSession, type BlockEdit, type BlockCapabilityInfo, type IRBlock } from 'kordoc';
import { logger } from '../../infra/logger.js';
import { outputFile } from '../output/index.js';
import { atomicWriteFile, READ_ONLY } from '../files/io.js';
import { writeWithBackup } from '../files/backup.js';
import { skipReason } from '../skip-reason.js';

/** 동시 보유 세션 상한 — 초과 시 가장 오래 안 쓴 세션 강제 종료 */
const MAX_SESSIONS = 4;
/** undo 스냅샷 깊이 상한 (문서당) */
const UNDO_LIMIT = 50;
/** 응답 doc_b64 동봉 상한 — fill 모듈과 동일 가드 */
const MAX_INLINE_DOC_BYTES = 30 * 1024 * 1024;

function isZip(buf: Uint8Array): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

interface EditSessionEntry {
  session: HwpxSession;
  /** 패치 직전 바이트 스냅샷 (가장 최근이 마지막) */
  undoStack: Uint8Array[];
  redoStack: Uint8Array[];
  lastAccess: number;
  /** 이 세션이 쓴 파일마다 쓴 뒤의 크기·수정 시각·내용 지문: 다음 저장 전에 그사이 바깥(한/글)에서 고쳐 저장했는지 본다 */
  written?: Map<string, { size: number; mtimeMs: number; sha256: string }>;
}

/** 문서 편집이 저장하려는 파일을 그사이 다른 프로그램에서 고쳐 저장했다. 화면이 이 문장을 보고 덮어쓸지 묻는다 */
export const EDIT_CHANGED_OUTSIDE = '저장한 뒤 다른 프로그램에서 고쳐 저장한 파일입니다. 덮어쓰면 그쪽에서 고친 판은 백업으로만 남습니다.';
const statOf = (path: string): { size: number; mtimeMs: number } | undefined => {
  try { const st = statSync(path); return { size: st.size, mtimeMs: st.mtimeMs }; } catch { return undefined; }
};

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
/** 디스크 파일이 이 세션이 쓴 판(mine)과 다른가: 크기·수정 시각이 같으면 내용 지문까지 (편집기 저장 changedSince 와 같은 판정).
 *  크기·수정 시각만 보았더니 둘 다 같은 바깥 고침(수정 시각을 지키는 동기화·복사 도구가 내려놓은 판)을 묻지 않고 덮었다 */
async function changedSince(path: string, mine: { size: number; mtimeMs: number; sha256: string }): Promise<boolean> {
  const now = statOf(path);
  if (!now) return false;
  if (now.size !== mine.size || Math.abs(now.mtimeMs - mine.mtimeMs) >= 2) return true;
  try { return sha(await readFile(path)) !== mine.sha256; } catch { return false; }
}

const sessions = new Map<string, EditSessionEntry>();

function getSession(id: string): EditSessionEntry {
  const entry = sessions.get(id);
  if (!entry) throw new Error('편집 세션이 없거나 만료되었습니다. 문서를 다시 여세요.');
  entry.lastAccess = Date.now();
  return entry;
}

function evictIfNeeded(): void {
  while (sessions.size >= MAX_SESSIONS) {
    let oldest: string | null = null;
    let oldestAt = Infinity;
    for (const [id, e] of sessions) {
      if (e.lastAccess < oldestAt) { oldestAt = e.lastAccess; oldest = id; }
    }
    if (!oldest) break;
    sessions.delete(oldest);
    logger.info(`[edit] 세션 상한 초과 — 최저 사용 세션 종료: ${oldest}`);
  }
}

// ── 직렬화 뷰 ──
// IRBlock은 imageData(바이너리) 등 무거운 필드를 포함하므로 그대로 보내지 않고
// 에디터에 필요한 최소 형태로 줄인다.

export interface EditCellView {
  text: string;
  rowSpan: number;
  colSpan: number;
}

export interface EditBlockView {
  index: number;
  type: string;
  text?: string;
  level?: number;
  table?: { rows: number; cols: number; cells: Array<Array<EditCellView | null>> };
}

function toBlockView(block: IRBlock, index: number): EditBlockView {
  const view: EditBlockView = { index, type: block.type };
  if (block.text !== undefined) view.text = block.text;
  if (block.level !== undefined) view.level = block.level;
  if (block.type === 'table' && block.table) {
    view.table = {
      rows: block.table.rows,
      cols: block.table.cols,
      cells: block.table.cells.map((row) =>
        row.map((c) => (c ? { text: c.text, rowSpan: c.rowSpan, colSpan: c.colSpan } : null))),
    };
  }
  return view;
}

export interface EditStateResult {
  success: boolean;
  session_id: string;
  blocks: EditBlockView[];
  capabilities: BlockCapabilityInfo[];
  can_undo: boolean;
  can_redo: boolean;
  doc_b64?: string;
  error?: string;
}

/** 고칠 수 없는 까닭도 화면 글로: 편집 화면이 "여기는 고칠 수 없습니다: …" 에 그대로 싣는다
 *  ("문단 내 강제 줄바꿈 포함 — 수정 시 줄바꿈 보존 불가로 미지원 (v1)" 이 떴다) */
function shownCapability(cap: BlockCapabilityInfo): BlockCapabilityInfo {
  return {
    ...cap,
    ...(cap.reason ? { reason: skipReason(cap.reason) } : {}),
    ...(cap.cells ? { cells: cap.cells.map((row) => row.map((c) => (c.reason ? { ...c, reason: skipReason(c.reason) } : c))) } : {}),
  };
}

function stateResult(id: string, entry: EditSessionEntry, includeDoc: boolean): EditStateResult {
  const bytes = entry.session.bytes;
  return {
    success: true,
    session_id: id,
    blocks: entry.session.blocks.map(toBlockView),
    capabilities: entry.session.capabilities().map(shownCapability),
    can_undo: entry.undoStack.length > 0,
    can_redo: entry.redoStack.length > 0,
    ...(includeDoc && bytes.length <= MAX_INLINE_DOC_BYTES ? { doc_b64: Buffer.from(bytes).toString('base64') } : {}),
  };
}

// ── edit_open ──

export interface EditOpenParams {
  input_path?: string;
  doc_b64?: string;
  /** 응답에 문서 바이트 동봉 (기본 true — 프론트 rhwp 미리보기) */
  include_doc?: boolean;
}

export async function editOpen(params: EditOpenParams, signal?: AbortSignal): Promise<EditStateResult> {
  const { input_path, doc_b64, include_doc = true } = params;
  const bytes = doc_b64
    ? new Uint8Array(Buffer.from(doc_b64, 'base64'))
    : new Uint8Array(await readFile(input_path!));
  if (!isZip(bytes)) throw new Error('HWPX 문서만 미리보기에서 고칠 수 있습니다. HWP 5.x는 HWPX로 변환한 뒤 쓰세요.');
  signal?.throwIfAborted();

  evictIfNeeded();
  const session = await HwpxSession.open(bytes);
  const id = randomUUID();
  const entry: EditSessionEntry = { session, undoStack: [], redoStack: [], lastAccess: Date.now() };
  sessions.set(id, entry);
  logger.info(`[edit_open] 세션 ${id} — 블록 ${session.blocks.length}개 (활성 세션 ${sessions.size})`);
  return stateResult(id, entry, include_doc);
}

// ── edit_patch ──

export interface EditPatchParams {
  session_id: string;
  edits: BlockEdit[];
  include_doc?: boolean;
}

export interface EditPatchResult extends EditStateResult {
  applied: number;
  skipped: Array<{ reason: string; detail?: string }>;
}

export async function editPatch(params: EditPatchParams, signal?: AbortSignal): Promise<EditPatchResult> {
  const { session_id, edits, include_doc = true } = params;
  if (!Array.isArray(edits) || edits.length === 0) throw new Error('편집 목록이 비어 있습니다 ("edits")');
  const entry = getSession(session_id);
  signal?.throwIfAborted();

  const before = entry.session.bytes;
  const result = await entry.session.patchBlocks(edits);
  const skipped = result.skipped.map((s) => ({ reason: skipReason(s.reason), detail: s.before ?? s.after }));
  if (!result.success) {
    return {
      ...stateResult(session_id, entry, false),
      success: false, applied: 0, skipped,
      error: result.error ?? '적용 실패',
    };
  }
  if (result.applied > 0) {
    entry.undoStack.push(before);
    if (entry.undoStack.length > UNDO_LIMIT) entry.undoStack.shift();
    entry.redoStack = [];
  }
  logger.info(`[edit_patch] 세션 ${session_id} — 적용 ${result.applied} / 건너뜀 ${skipped.length}`);
  return { ...stateResult(session_id, entry, include_doc), applied: result.applied, skipped };
}

// ── edit_undo / edit_redo ──

export interface EditHistoryParams {
  session_id: string;
  include_doc?: boolean;
}

export async function editUndo(params: EditHistoryParams, signal?: AbortSignal): Promise<EditStateResult> {
  const { session_id, include_doc = true } = params;
  const entry = getSession(session_id);
  const prev = entry.undoStack.pop();
  if (!prev) throw new Error('되돌릴 변경이 없습니다');
  signal?.throwIfAborted();
  entry.redoStack.push(entry.session.bytes);
  entry.session = await HwpxSession.open(prev);
  logger.info(`[edit_undo] 세션 ${session_id} — 남은 undo ${entry.undoStack.length}`);
  return stateResult(session_id, entry, include_doc);
}

export async function editRedo(params: EditHistoryParams, signal?: AbortSignal): Promise<EditStateResult> {
  const { session_id, include_doc = true } = params;
  const entry = getSession(session_id);
  const next = entry.redoStack.pop();
  if (!next) throw new Error('다시 실행할 변경이 없습니다');
  signal?.throwIfAborted();
  entry.undoStack.push(entry.session.bytes);
  if (entry.undoStack.length > UNDO_LIMIT) entry.undoStack.shift();
  entry.session = await HwpxSession.open(next);
  logger.info(`[edit_redo] 세션 ${session_id} — 남은 redo ${entry.redoStack.length}`);
  return stateResult(session_id, entry, include_doc);
}

// ── edit_save ──

export interface EditSaveParams {
  session_id: string;
  output_path: string;
  /** 이 편집에서 처음 저장 — 같은 이름 파일(지난번 편집본)이 있으면 덮지 않고 새 이름으로 */
  fresh?: boolean;
  /** 바깥에서 고친 파일이어도 덮는다 (사용자가 덮어쓰기를 골랐다) */
  force?: boolean;
}

export async function editSave(params: EditSaveParams): Promise<{ success: boolean; output_path: string; backup_path?: string }> {
  const { session_id } = params;
  const entry = getSession(session_id);
  if (!params.fresh) return saveTo(entry, params, params.output_path);
  // 처음 저장은 이름을 빈 파일로 먼저 잡는다(같은 이름이 있으면 다음 번호): 고르기만 하면 같은 이름을 고른 두 편집(다른 폴더의 같은 이름 문서를
  // 본창과 문서 카드 창에서)의 첫 저장이 겹칠 때 뒤 저장이 앞 저장을 덮고 둘 다 같은 경로를 돌려줬다. 못 쓰면 잡아 둔 빈 파일을 지운다
  const claimed = outputFile({ output_path: params.output_path, name: basename(params.output_path), claim: true });
  return saveTo(entry, params, claimed, true).catch(async (err) => { await rm(claimed, { force: true }).catch(() => undefined); throw err; });
}

/** output_path 에 쓴다. claimed: 방금 잡아 둔 빈 파일 자리(백업할 앞 판이 없다) */
async function saveTo(entry: ReturnType<typeof getSession>, params: EditSaveParams, output_path: string, claimed = false): Promise<{ success: boolean; output_path: string; backup_path?: string }> {
  const { session_id } = params;
  // 이 세션이 쓴 뒤 바깥에서 고쳐 저장했으면 묻지 않고 덮지 않는다: 30초 자동 저장이 한/글에서 고친 판을 백업으로만 남기고 덮었다
  const mine = entry.written?.get(output_path);
  const outside = !!mine && (await changedSince(output_path, mine));
  if (!params.force && outside) throw new Error(EDIT_CHANGED_OUTSIDE);
  await mkdir(dirname(output_path), { recursive: true });
  // 읽기 전용 파일은 쓰기 전에 가려 그렇다고 알린다(편집기 저장 write_file·문서 수합과 같은 확인). 안 보면 권한으로 잠근 파일은 임시 파일을
  // 다시 여는 데서 막혀 "이 위치에 접근할 권한이 없습니다. 다른 폴더를 고르거나…" 로 알렸다(폴더가 아니라 파일이 읽기 전용이다).
  // 바꿔 넣기 자체는 폴더 권한만 본다: 내가 쓸 수 없는 남의 파일(공유 폴더)은 이 확인이 없으면 덮인다
  await access(output_path, constants.W_OK).catch((err: NodeJS.ErrnoException) => { if (err.code === 'EACCES' || err.code === 'EPERM') throw new Error(READ_ONLY); });
  // 임시 파일에 다 쓴 뒤 바꿔 넣는다 (쓰다 끊기면 반쯤 쓴 파일이 남지 않게). 앱이 마지막으로 쓴 판이 아니면(첫 저장 뒤 한글에서 고친 판)
  // 옆에 백업을 남긴다: 30초 자동 저장이 한글에서 고친 내용을 말없이 덮었다.
  // 바깥에서 고친 판을 덮어쓰기로 덮을 때는 늘 남긴다(editor_write 와 같다): 앱의 한글 편집기가 저장한 판은 "앱이 쓴 판"으로 적혀 백업 없이 사라졌다
  const bytes = entry.session.bytes;
  const backup = await writeWithBackup(output_path, bytes, () => atomicWriteFile(output_path, bytes), !claimed, outside);
  const after = statOf(output_path);
  if (after) (entry.written ??= new Map()).set(output_path, { ...after, sha256: sha(bytes) });
  // 로그에는 파일 이름만 (MCP 엔진의 stderr 는 AI 프로그램 로그에 남는다)
  logger.info(`[edit_save] 세션 ${session_id} → ${basename(output_path)}${backup ? ` (백업 ${basename(backup)})` : ''}`);
  return { success: true, output_path, ...(backup ? { backup_path: backup } : {}) };
}

// ── edit_close ──

export async function editClose(params: { session_id: string }): Promise<{ success: boolean }> {
  sessions.delete(params.session_id);
  logger.info(`[edit_close] 세션 ${params.session_id} 종료 (활성 ${sessions.size})`);
  return { success: true };
}

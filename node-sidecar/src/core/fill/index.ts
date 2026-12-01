/**
 * 양식 채우기 작업대 (KorDoc Studio Phase B) — kordoc v3.1 에디터 API 연동.
 *
 * - formSchema: 양식 필드 인식 + 타입 추론 (FillWizard 좌측 폼 자동 생성)
 * - formFill: fillHwpx 바이트 보존 채우기 + 재파싱 검증 배지
 * - patchBlocks: 블록 단위 증분 패치 (Phase C 클릭-편집 대비, stateless)
 *
 * Phase B 제약: 채우기/패치는 HWPX 전용 (HWP5 빈 셀 채우기는 Phase E R&D).
 */

import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  parse, extractFormSchema, fillHwpx, fillWithUniqueGuard, patchHwpxBlocks, compare, diffBlocks,
  type FormFieldSchema, type BlockEdit, type DiffResult, type IRBlock,
} from 'kordoc';
import { outputFile, sameFile, stemOf } from '../output/index.js';
import { atomicWriteFile } from '../files/io.js';
import { withVersionXml } from '../merge/hwpx-merge.js';
import { sendProgress } from '../../infra/progress.js';
import { logger } from '../../infra/logger.js';

/** HWPX = ZIP 매직 (PK\x03\x04) — fillHwpx/patchBlocks가 지원하는 유일한 컨테이너 */
function isZip(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

/** 미리보기/편집용 문서 바이트 동봉 상한 — IPC JSON 직렬화 비용 가드 */
const MAX_INLINE_DOC_BYTES = 30 * 1024 * 1024;

// ── 표 머리 행 ──

/** 표 머리 칸에 흔히 쓰는 말 — "항목 | 내용", "구분 | 내용" 같은 머리 행은 채울 칸이 아니다 */
const HEADER_WORDS = new Set(['항목', '항목명', '내용', '세부내용', '구분', '분류', '비고', '값', '사항', '기재사항', '기재내용', '기재란', '작성란', '입력란']);
const headerWord = (s: string) => HEADER_WORDS.has(s.replace(/[\s:：()（）·*※★]/g, ''));

/** 라벨과 값이 모두 머리 말이면 표 머리 행 (예: 항목 | 내용) */
export function isHeaderField(label: string, value: string): boolean {
  return headerWord(label) && headerWord(value);
}

/** 값을 넣은 곳 — 표 칸 좌표(0부터). 누름틀·표 밖 본문은 target 없음 */
export interface FillTarget { table: number; row: number; col: number }

// ── form_schema ──

export interface FormSchemaParams {
  input_path: string;
  pages?: string;
  /** true면 응답에 문서 바이트(base64) 동봉 — 프론트 rhwp 미리보기용 */
  include_doc?: boolean;
}

export interface FormSchemaRpcResult {
  success: boolean;
  fields: FormFieldSchema[];
  confidence: number;
  /** 채우기 지원 여부 (HWPX만 true) */
  fillable: boolean;
  /** fillable=false 사유 (한국어) */
  fillable_reason?: string;
  /** include_doc 시 원본 문서 base64 (HWPX) */
  doc_b64?: string;
  error?: string;
}

/** 칸 찾기용 블록. kordoc 칸 찾기는 일반 문단에서만 "라벨: 값" 줄을 본다. kordoc 4.25.35 부터 큰 글자의 "자문위원 성명: 작성일자:" 줄이
 *  제목으로 읽혀 성명·작성일자 칸이 사라졌다 → 라벨 쌍점이 든 제목 줄은 문단으로 본다 (양식·서식 분석이 같이 쓴다) */
export function formBlocks(blocks: IRBlock[]): IRBlock[] {
  return blocks.map((b) => (b.type === 'heading' && /[:：]/.test(b.text ?? '') ? { ...b, type: 'paragraph' as const } : b));
}

/** kordoc 칸 이름 맞추기 꼴 (빈칸·쌍점·괄호·가운뎃점 무시) */
const normLabel = (l: string) => l.trim().replace(/<\/?su[bp]>/g, '').replace(/[:：\s()（）·]/g, '');

/** 값 이름과 꼭 맞는 칸이 있는데 앞부분만 같은 다른 칸(주소 → 주소지)까지 채웠으면 그 다른 칸은 막고 다시 채운다.
 *  막지 않으면 두 칸이 다 채워져 같은 이름 칸 막이가 "여러 곳"으로 보고 그 값을 통째로 빼서, 주소가 양식 채우기·명부 채우기
 *  어디에도 안 들어갔다. 꼭 맞는 칸이 없으면(성명 → 성명(한글)) 앞부분 맞추기는 그대로 */
export async function fillExact(buf: ArrayBuffer, values: Parameters<typeof fillHwpx>[1], blocked?: Set<string>) {
  const first = await fillHwpx(buf, values, blocked);
  const key = (f: { key?: string }) => (f.key ? normLabel(f.key) : '');
  const exact = new Set(first.filled.filter((f) => key(f) && normLabel(f.label) === key(f)).map(key));
  const spill = first.filled.filter((f) => exact.has(key(f)) && normLabel(f.label) !== key(f)).map((f) => normLabel(f.label));
  return spill.length ? fillHwpx(buf, values, new Set([...(blocked ?? []), ...spill])) : first;
}

/** fillExact 에 같은 이름 칸 막이(fillWithUniqueGuard)를 더한 채우기 */
export const fillGuarded = (buf: ArrayBuffer, values: Parameters<typeof fillHwpx>[1]) =>
  fillWithUniqueGuard(values, (v, blocked) => fillExact(buf, v, blocked));

export async function formSchema(params: FormSchemaParams, signal?: AbortSignal): Promise<FormSchemaRpcResult> {
  const { input_path, pages, include_doc } = params;
  logger.info(`[form_schema] 시작: ${input_path}`);
  signal?.throwIfAborted();

  const buffer = await readFile(input_path);
  signal?.throwIfAborted();

  // 양식 칸은 원본 표 구조로 읽는다 (다른 양식 경로의 keepLayout 과 같다). 보이지 않는 틀 표를 풀면 "성명·작성일자" 칸을 못 찾았다(kordoc 4.25.35)
  const result = await parse(toArrayBuffer(buffer), { pages, layoutTables: 'keep' });
  if (!result.success) {
    return { success: false, fields: [], confidence: 0, fillable: false, error: result.error };
  }

  const raw = extractFormSchema(formBlocks(result.blocks));
  const schema = { ...raw, fields: raw.fields.filter((f) => !isHeaderField(f.label, f.value)) };
  const hwpx = isZip(buffer) && result.fileType === 'hwpx';
  const out: FormSchemaRpcResult = {
    success: true,
    fields: schema.fields,
    confidence: schema.confidence,
    fillable: hwpx,
    ...(hwpx ? {} : { fillable_reason: 'HWPX 양식만 채울 수 있습니다. 한컴오피스에서 HWPX로 저장한 뒤 다시 시도하세요.' }),
  };
  if (include_doc && hwpx && buffer.length <= MAX_INLINE_DOC_BYTES) {
    out.doc_b64 = buffer.toString('base64');
  }
  logger.info(`[form_schema] ${schema.fields.length}개 필드 (confidence ${schema.confidence}, fillable=${hwpx})`);
  return out;
}

// ── form_fill ──

export interface FormFillParams {
  input_path: string;
  /** 라벨 → 값 */
  values: Record<string, string>;
  /** 미지정 시 설정 출력 폴더 → 원본 폴더, 파일명 `{stem}_채움.hwpx` */
  output_path?: string;
  /** true면 저장 없이 결과 바이트만 반환 (미리보기 갱신용) */
  dry_run?: boolean;
  /** 응답에 채워진 문서 base64 동봉 (기본 true — 미리보기 갱신) */
  include_doc?: boolean;
  /** 저장 창에서 바꾸기까지 확인한 자리면 true: 있는 파일을 덮어쓴다. 아니면 (2) 를 붙인다 */
  overwrite?: boolean;
}

export interface FormFillRpcResult {
  success: boolean;
  /** target: 값을 쓴 표 칸 (kordoc fillHwpx filled[].target). source 'clickhere' 는 누름틀 */
  filled: Array<{ label: string; value: string; target?: FillTarget; source?: 'clickhere' }>;
  unmatched: string[];
  /** 같은 이름 칸이 여러 곳이라 남의 칸을 덮지 않으려고 넣지 않은 이름 (fillWithUniqueGuard) */
  rejected: string[];
  output_path: string;
  /** 재파싱 검증: 채움 전→후 diff에서 modified 수 (changes ≥ filled 수 미만이면 정상 범위) */
  verification: { reparse_ok: boolean; changed_blocks: number };
  doc_b64?: string;
  error?: string;
}

export async function formFill(params: FormFillParams, signal?: AbortSignal): Promise<FormFillRpcResult> {
  const { input_path, values, output_path, dry_run, include_doc = true } = params;
  const labels = Object.keys(values ?? {});
  if (labels.length === 0) throw new Error('채울 값이 없습니다 ("values" 비어 있음)');

  logger.info(`[form_fill] 시작: ${input_path} (${labels.length}개 값)`);
  sendProgress({ current: 0, total: 3, message: '양식을 읽는 중' });
  signal?.throwIfAborted();

  const buffer = await readFile(input_path);
  if (!isZip(buffer)) {
    throw new Error('HWPX 양식만 채울 수 있습니다. HWP 5.x는 HWPX로 변환한 뒤 쓰세요.');
  }
  signal?.throwIfAborted();

  sendProgress({ current: 1, total: 3, message: '원본 서식 그대로 값을 채우는 중' });
  // 같은 이름이 여러 곳에 있는 칸은 넣지 않고 알린다 (대표자 칸에 다른 사람 값이 들어가는 일을 막는다)
  const src = toArrayBuffer(buffer);
  const fill = await fillGuarded(src, values);
  // 예전 판으로 만든 양식에는 version.xml 이 없다 → 채운 문서에는 넣어 둔다
  const filledBuf = Buffer.from(await withVersionXml(new Uint8Array(fill.buffer)));

  // 재파싱 검증 — 채움 결과가 파싱 가능하고 변경이 채움 범위 안인지 기계 증명
  sendProgress({ current: 2, total: 3, message: '다시 읽어 확인하는 중' });
  let verification = { reparse_ok: false, changed_blocks: -1 };
  try {
    // 칸 찾기와 같은 기준으로 견준다: 엔진은 큰 글자의 "성명: 작성일자:" 줄을 빈 칸일 때는 문단, 채운 뒤에는 제목으로 읽어
    // 값만 넣었는데 문단 삭제·제목 추가로 보여 "다시 읽기 실패"가 됐다 (kordoc 4.25.36)
    const [a, b] = await Promise.all([parse(toArrayBuffer(buffer), { layoutTables: 'keep' }), parse(toArrayBuffer(filledBuf), { layoutTables: 'keep' })]);
    const diff: DiffResult = a.success && b.success ? diffBlocks(formBlocks(a.blocks), formBlocks(b.blocks)) : await compare(toArrayBuffer(buffer), toArrayBuffer(filledBuf));
    verification = {
      reparse_ok: diff.stats.added === 0 && diff.stats.removed === 0,
      changed_blocks: diff.stats.modified,
    };
  } catch (e) {
    logger.warn(`[form_fill] 검증 diff 실패: ${e instanceof Error ? e.message : e}`);
  }

  let outPath = '';
  if (!dry_run) {
    // 덮어쓰기는 저장 창에서 확인받은 자리만. 양식 원본 자리는 덮지 않는다 (빈 양식을 잃는다)
    const overwrite = params.overwrite === true && !!output_path && !sameFile(output_path, input_path);
    outPath = outputFile({ output_path, source: input_path, name: `${stemOf(input_path)}_채움.hwpx`, overwrite });
    // 덮어쓰기를 확인받은 자리도 옆에 다 쓴 뒤 바꿔 넣는다 (쓰다 끊기면 덮던 파일까지 잃는다)
    await atomicWriteFile(outPath, filledBuf);
  }

  sendProgress({ current: 3, total: 3, message: `칸 ${fill.filled.length}개를 채웠습니다${outPath ? ` → ${basename(outPath)}` : ''}` });
  logger.info(`[form_fill] filled=${fill.filled.length} unmatched=${fill.unmatched.length} verify=${JSON.stringify(verification)}`);

  return {
    success: true,
    filled: fill.filled.map((f) => ({ label: f.label, value: f.value, ...(f.target ? { target: f.target } : {}), ...(f.source ? { source: f.source } : {}) })),
    unmatched: fill.unmatched,
    rejected: fill.rejected,
    output_path: outPath,
    verification,
    ...(include_doc && filledBuf.length <= MAX_INLINE_DOC_BYTES ? { doc_b64: filledBuf.toString('base64') } : {}),
  };
}

// ── patch_blocks ──

export interface PatchBlocksParams {
  /** 둘 중 하나 필수 — doc_b64 우선 (프론트가 들고 있는 최신 상태) */
  input_path?: string;
  doc_b64?: string;
  edits: BlockEdit[];
  output_path?: string;
  include_doc?: boolean;
}

export interface PatchBlocksRpcResult {
  success: boolean;
  applied: number;
  skipped: Array<{ reason: string; detail?: string }>;
  /** 패치 전→후 diff 요약 (session changes 의미 — 적용 편집 수만큼 modified가 정상) */
  changed_blocks: number;
  output_path: string;
  doc_b64?: string;
  error?: string;
}

export async function patchBlocks(params: PatchBlocksParams, signal?: AbortSignal): Promise<PatchBlocksRpcResult> {
  const { input_path, doc_b64, edits, output_path, include_doc = true } = params;
  if (!Array.isArray(edits) || edits.length === 0) throw new Error('편집 목록이 비어 있습니다 ("edits")');

  const bytes = doc_b64
    ? Buffer.from(doc_b64, 'base64')
    : await readFile(input_path!);
  if (!isZip(bytes)) throw new Error('HWPX 문서만 블록 패치를 지원합니다');
  signal?.throwIfAborted();

  logger.info(`[patch_blocks] ${edits.length}개 편집`);
  const result = await patchHwpxBlocks(new Uint8Array(bytes), edits);
  if (!result.success || !result.data) {
    return {
      success: false, applied: result.applied, changed_blocks: 0, output_path: '',
      skipped: result.skipped.map((s) => ({ reason: s.reason, detail: s.before ?? s.after })),
      error: result.error ?? '적용 실패',
    };
  }

  const patched = Buffer.from(result.data);
  let outPath = '';
  if (output_path) {
    // 계약대로 있는 파일은 덮지 않는다(같은 이름이면 (2)) — 원본 경로를 주면 원본을 제자리에서 덮어썼다
    outPath = outputFile({ output_path, name: basename(output_path) });
    await writeFile(outPath, patched);
  }

  return {
    success: true,
    applied: result.applied,
    skipped: result.skipped.map((s) => ({ reason: s.reason, detail: s.before ?? s.after })),
    changed_blocks: result.changes?.stats.modified ?? -1,
    output_path: outPath,
    ...(include_doc && patched.length <= MAX_INLINE_DOC_BYTES ? { doc_b64: patched.toString('base64') } : {}),
  };
}

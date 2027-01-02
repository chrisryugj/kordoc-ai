/**
 * 양식 채우기 작업대 (KorDoc Studio Phase B) — kordoc v3.1 에디터 API 연동.
 *
 * - formSchema: 양식 필드 인식 + 타입 추론 (FillWizard 좌측 폼 자동 생성)
 * - formFill: fillHwpx 바이트 보존 채우기 + 재파싱 검증 배지
 * - patchBlocks: 블록 단위 증분 패치 (Phase C 클릭-편집 대비, stateless)
 *
 * Phase B 제약: 채우기/패치는 HWPX 전용 (HWP5 빈 셀 채우기는 Phase E R&D).
 */

import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  extractClickHereFields, extractFormSchema, fillHwpx, fillWithUniqueGuard, inferFieldType, patchHwpxBlocks, compare, diffBlocks, isLabelCell,
  type FormFieldSchema, type BlockEdit, type DiffResult,
  type IRBlock,
} from 'kordoc';
import { outputFile, sameFile, stemOf } from '../output/index.js';
import { kordocPages } from '../render/index.js';
import { parseBytes } from '../converter/index.js';
import { atomicWriteFile } from '../files/io.js';
import { overwriteBacked, rememberMade } from '../files/backup.js';
import { withVersionXml } from '../merge/hwpx-merge.js';
import { sendProgress } from '../../infra/progress.js';
import { logger } from '../../infra/logger.js';
import { errorText, toUserError } from '../errors.js';
import { skipReason } from '../skip-reason.js';
import { choiceCells, eachTable, hasBox, writeChoiceCells } from './cells.js';
import { fillRaw } from './worker.js';
import { asksOther, holdsPerson, isPrintedLabel, keepsLabel } from './labels.js';
import { anyVar, docVars, fillDocVars, leftVars, lockedLabels, placeVars, splitValues, type DocVars, type VarKind, type VarList, type VarRows } from './vars.js';
import { unmarkDoc } from '../converter/marks.js';
import JSZip from 'jszip';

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

/** 칸 목록의 칸. table: 칸이 든 표 번호(채우기 결과 target 과 같은 차례, 표 밖 본문 칸·못 맞춘 칸은 없음) */
export type SchemaField = FormFieldSchema & { table?: number; /** 글자로 적은 변수("{{성명}}")의 종류. 표 칸이면 없음 */ var?: VarKind };

// ── form_schema ──

export interface FormSchemaParams {
  input_path: string;
  pages?: string;
  /** true면 응답에 문서 바이트(base64) 동봉 — 프론트 rhwp 미리보기용 */
  include_doc?: boolean;
}

export interface FormSchemaRpcResult {
  success: boolean;
  fields: SchemaField[];
  /** 줄마다 반복하는 목록("{{#명단}} … {{/명단}}")과 항목 이름: form_fill rows 로 채운다 */
  lists?: VarList[];
  confidence: number;
  /** 채우기 지원 여부 (HWPX만 true) */
  fillable: boolean;
  /** fillable=false 사유 (한국어) */
  fillable_reason?: string;
  /** include_doc 시 원본 문서 base64 (HWPX) */
  doc_b64?: string;
  /** 읽은 양식의 내용 지문: 저장할 때 form_fill expect_stamp 로 돌려주면 그새 바뀐 양식을 알린다 */
  stamp?: string;
  error?: string;
}

const stampOf = (bytes: Buffer) => createHash('sha1').update(bytes).digest('hex');
/** 화면(FillWizard FORM_CHANGED)이 앞머리로 알아본다 */
export const FORM_CHANGED_OUTSIDE = '채우기 창을 연 뒤 다른 프로그램에서 고쳐 저장한 양식입니다. 칸을 다시 확인한 뒤 저장하세요.';

/** 같은 이름 칸 막이(fillWithUniqueGuard)를 더한 채우기. extra: 어떤 값으로도 채우지 않을 칸 이름(정규화).
 *  kordoc 채우기는 fillRaw 로: 큰 표가 든 서식은 작업자에서 채우고, signal 이 멈추면 그 작업자를 끝낸다.
 *  left: 값을 앞 칸에만 넣고 비워 둔 같은 이름의 빈칸. kordoc 4.26.45~ 의 막이는 이것도 세어 그 이름을 통째로 빼므로(신청인·대리인 칸 이름이
 *  같은 서식에서 앞 칸에 들어가던 값까지 빠진다) 막이에는 주지 않고 따로 돌려준다. 화면은 sameLeft 로 알린다 */
export async function fillGuarded(buf: ArrayBuffer, values: Parameters<typeof fillWithUniqueGuard>[0], extra?: Set<string>, signal?: AbortSignal) {
  let left: Awaited<ReturnType<typeof fillRaw>>['left'];
  const r = await fillWithUniqueGuard(values, async (v, blocked) => {
    const { left: blank, ...fill } = await fillRaw(buf, v, extra?.size ? new Set([...(blocked ?? []), ...extra]) : blocked, signal);
    left = blank;
    return fill;
  });
  return { ...r, left };
}
/** 값을 앞 칸에만 넣고 같은 이름의 빈칸을 비워 둔 이름 */
export const sameLeft = (fill: { left?: Array<{ key?: string }> }, names: string[]): string[] => names.filter((n) => fill.left?.some((f) => f.key === normLabel(n)));

/** kordoc 과 같은 칸 이름 정규화 (filled[].key · 막을 칸 이름의 열쇠) */
export const normLabel = (l: string) => l.trim().replace(/<\/?su[bp]>/g, '').replace(/[:：\s()（）·]/g, '');
const squashed = (t: string) => t.replace(/\s+/g, '');

type ReadBack = { ok: boolean; tables: string[][][]; spans: number[][][]; markdown: string; text: string; fields: SchemaField[]; blocks: IRBlock[] };
/** 같은 바이트(같은 ArrayBuffer)를 다시 읽지 않게: 미리보기 한 번이 원본·채운 사본을 단계마다 다시 읽어 파싱 5~10번 몫이었다(64차) */
const readCache = new WeakMap<ArrayBuffer, Promise<ReadBack>>();

/** 다시 읽은 표 칸 글(채우기 결과 target 의 표 번호 차례), 빈칸을 뺀 본문 글, 칸 찾기와 같은 칸 목록(표 번호 포함) */
export function readBack(buf: ArrayBuffer): Promise<ReadBack> {
  let p = readCache.get(buf);
  if (!p) {
    p = readOnce(buf);
    readCache.set(buf, p);
  }
  return p;
}
/** 마지막으로 채운 원본(내용 sha1)의 읽기: 미리보기는 값을 고칠 때마다 같은 원본으로 다시 불려 그때마다 원본을 다시 읽었다 */
let lastOriginal: { hash: string; read: Promise<ReadBack> } | null = null;
function rememberOriginal(src: ArrayBuffer, hash: string) {
  if (lastOriginal?.hash === hash) { readCache.set(src, lastOriginal.read); return; }
  const read = readBack(src);
  // 기다리는 쪽(채우기·확인)이 오류를 받는다. 여기서는 처리 안 된 거절로 남지 않게만
  read.catch(() => undefined);
  lastOriginal = { hash, read };
}
async function readOnce(buf: ArrayBuffer): Promise<ReadBack> {
  // 큰 문서(풀린 XML 30MB~)는 작업자에서 읽는다(parseBytes): 채운 뒤 확인하는 읽기가 엔진 스레드를 문서마다 1~2초씩 멈췄다
  const r = await parseBytes(Buffer.from(buf), { layoutTables: 'keep', keepTrailingEmptyCols: true, reflowPages: false });
  const tables: string[][][] = [];
  const spans: number[][][] = [];
  if (!r.success) return { ok: false, tables, spans, markdown: '', text: '', fields: [], blocks: [] };
  eachTable(r.blocks, (b) => {
    tables.push(b.table!.cells.map((row) => row.map((c) => c?.text ?? '')));
    spans.push(b.table!.cells.map((row) => row.map((c) => c?.colSpan ?? 1)));
  });
  return { ok: true, tables, spans, markdown: r.markdown, text: squashed(r.markdown), fields: withTables(r.blocks, extractFormSchema(r.blocks).fields), blocks: r.blocks };
}

type Filled = Awaited<ReturnType<typeof fillGuarded>>['filled'][number];
const cellAt = (tables: string[][][], t?: FillTarget) => squashed(t ? tables[t.table]?.[t.row]?.[t.col] ?? '' : '');

/** 칸 글 속 빈 괄호에 넣은 것("지하(  )층" 의 "지하" 값): kordoc 은 칸 이름을 괄호 앞뒤를 이은 "지하층" 으로 알려 이름이 달라 보이지만 제자리다 */
function inParens(f: Filled, before: { tables: string[][][]; text: string }): boolean {
  const label = normLabel(f.label);
  if (!f.key || !label.startsWith(f.key)) return false;
  return (f.target ? cellAt(before.tables, f.target) : before.text).includes(`${f.key}()${label.slice(f.key.length)}`);
}

/** 보낸 이름과 다른 이름의 칸에 넣은 값이 그 칸에 있던 글을 지웠나 (값만 빼고 원래 글이 남았으면 지운 것이 아니다. 자리를 못 맞추면 지웠다고 하지 않는다) */
function erased(f: Filled, before: string[][][], after: string[][][]): boolean {
  if (!f.target) return false;
  const was = cellAt(before, f.target);
  const now = cellAt(after, f.target);
  const v = squashed(f.value);
  const at = v ? now.indexOf(v) : -1;
  if (at < 0) return false;
  return !!was && !`${now.slice(0, at)}${now.slice(at + v.length)}`.includes(was);
}

/** 채우기 + 다른 이름 칸 막이. kordoc 은 칸 이름이 보낸 이름으로 시작하거나 그 반대여도 맞춰서 "검침시간" 값이 다른 표의 "검침 시간대" 칸
 *  ("항목 구분" 머리 칸)을, "신고" 값이 "신고인" 칸("주소 (전화번호 )")을 덮었다. 이름이 다른 칸에 넣은 것 가운데 그 칸의 글을 지웠거나
 *  같은 값이 제 이름 칸에도 들어간 것은 그 칸을 막고 다시 채운다(막은 칸 대신 또 다른 칸이 잡힐 수 있어 몇 번까지). 남은 것은 elsewhere 로 알린다.
 *  체크 칸("□신고")·빈 괄호("지하(  )층")는 제자리이고, 보낸 다른 이름과 같은 칸은 막지 않는다(막으면 그 이름의 누름틀까지 막힌다).
 *  blocked: 막은 칸 이름(정규화). 명부로 여러 장 만들기는 미리보기에서 한 번 정해 줄마다 fillGuarded 에 넘긴다(줄마다 다시 읽지 않게).
 *  locked: 처음부터 채우지 않을 칸 이름(변수가 적힌 칸, vars.ts) */
export async function fillChecked(src: ArrayBuffer, values: Record<string, string>, signal?: AbortSignal, locked?: Set<string>) {
  const blocked = new Set<string>(locked);
  let fill = await fillGuarded(src, values, blocked, signal);
  const named = () => fill.filled.filter((f) => f.key && f.source !== 'clickhere' && normLabel(f.label) !== f.key
    && !(f.label.startsWith('□') && normLabel(f.label.slice(1)) === f.key));
  if (!named().length) return { fill, elsewhere: [], blocked };
  signal?.throwIfAborted();
  const before = await readBack(src);
  const stray = () => named().filter((f) => !inParens(f, before));
  const sent = new Set(Object.keys(values).map(normLabel));
  for (let round = 0; round < 5 && stray().length; round++) {
    signal?.throwIfAborted();
    const after = (await readBack(fill.buffer)).tables;
    const own = new Set(fill.filled.filter((g) => g.key && normLabel(g.label) === g.key).map((g) => g.key));
    const fresh = new Set(stray().filter((f) => !sent.has(normLabel(f.label)) && (own.has(f.key) || erased(f, before.tables, after)))
      .map((f) => normLabel(f.label)).filter((l) => !blocked.has(l)));
    // 막아도 그대로인 길(체크 칸 등 막을 칸 이름을 보지 않는 길)이면 같은 채우기를 되풀이하지 않는다
    if (!fresh.size) break;
    for (const l of fresh) blocked.add(l);
    signal?.throwIfAborted();
    fill = await fillGuarded(src, values, blocked, signal);
  }
  const name = (k: string) => Object.keys(values).find((l) => normLabel(l) === k) ?? k;
  return { fill, elsewhere: stray().map((f) => ({ key: name(f.key!), label: f.label })), blocked };
}

/** 칸 목록(form_schema)에서 칸 이름마다 그 이름 칸들의 자리(행·열, 표 번호를 알면 표) */
export type FillPlace = { row: number; col: number; table?: number };
export type FillPlaces = Record<string, FillPlace[]>;

/** RPC 로 받은 칸 자리: 이름마다 정수 행·열(·표) 목록만 */
export function toPlaces(x: unknown): FillPlaces | undefined {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return undefined;
  const out: FillPlaces = {};
  for (const [k, list] of Object.entries(x)) {
    if (!Array.isArray(list)) continue;
    const at = list.filter((p): p is FillPlace => !!p && Number.isInteger(p.row) && Number.isInteger(p.col))
      .map(({ row, col, table }) => (Number.isInteger(table) ? { row, col, table } : { row, col }));
    if (at.length) out[k] = at;
  }
  return Object.keys(out).length ? out : undefined;
}

/** 값이 들어간 표 칸이 칸 목록 자리의 줄(과 표)인가 */
const onPlace = (t: FillTarget, at: FillPlace[]) => at.some((p) => p.row === t.row && (p.table === undefined || p.table === t.table));

/** 선택지 칸 값(칸 목록 기존 값에서 □·[ ] 상자만 바꾼 칸 글)은 그 칸의 상자 글자만 바꾼다(cells.ts). filled 는 kordoc 채우기 결과 꼴.
 *  elsewhere: places 자리 칸만 바꾸고 같은 이름의 다른 칸은 그대로 둔 이름 */
async function fillChoices(src: ArrayBuffer, values: Record<string, string>, places?: FillPlaces, signal?: AbortSignal): Promise<{ buffer: ArrayBuffer; filled: Filled[]; elsewhere: string[] }> {
  if (!Object.values(values).some(hasBox)) return { buffer: src, filled: [], elsewhere: [] };
  const before = await readBack(src);
  signal?.throwIfAborted();
  const { cells, elsewhere } = choiceCells(values, before.fields, before.tables, places);
  const { buffer, written } = await writeChoiceCells(src, cells, before.blocks, async (b) => { const r = await readBack(b); return r.ok ? r.tables : null; });
  // 넣지 못한 선택지는 kordoc 채우기로 넘어가 그 길의 알림(같은 이름 칸이 여러 곳 등)을 받는다
  return {
    buffer,
    filled: written.map((c) => ({ label: c.name, key: normLabel(c.name), value: c.text, row: c.row, col: c.col, target: { table: c.table, row: c.row, col: c.col } })),
    elsewhere: elsewhere.filter((n) => written.some((c) => c.name === n)),
  };
}

/** "년 월 일"·"년 월 일 시 분"·"제   호"·"총   명" 같은 값 자리 글: 칸 찾기가 이름으로 잡기도 하지만 값을 넣을 자리다
 *  (명부로 여러 장에도 막이를 넣으면서 송달보고서 "송달일시"·인가대장 "인가번호" 열이 빠지지 않게 넓혔다) */
export const VALUE_SLOT = /^(?:\d*년\d*월\d*일(?:\d*시\d*분)?|제호|총[명실개건])$/;

/** 넣을 칸에 양식 글이 있어 kordoc 이 넣지 않은 값의 경고: 다른 칸 이름(4.26.28~ 는 "주민등록번호(법인의 경우 법인등록번호)" 도), 칸 안에 따로 있는
 *  이름표·서명란("성 명 : (인)"), 고르기 표지("[ ] 남 [ ] 여") (4.26.33~). 알아보지 못하면 "서식에 없는 이름"으로 알리게 된다 */
const KEPT_LABEL = /^입력 "(.+)" 의 값은 넣지 않았습니다: 칸 ".*" (?:옆|아래) 자리\(target 표 (\d+)·행 (\d+)·열 (\d+), 글 .*는 (?:다른 칸의 이름|이름표나 서명란이 따로 있는 칸|고르기 칸)이라/s;

/** 양식 채우기 자리 막이: fillChecked 로 채운 뒤 값이 들어간 표 칸을 보고, 넣지 않을 이름을 빼고 다시 채운다.
 *  - places(칸 목록의 표·행)를 받은 이름이 다른 줄 칸에 들어갔으면 misplaced: kordoc 은 띄어쓰기를 지운 이름으로 칸을 찾아
 *    신고인 줄의 "성 명" 값이 사망자 줄 "성명" 칸에, 경력 줄 "구 분" 값이 교육 줄 "구분" 칸에 들어갔는데 다시 읽어 확인함으로 나왔다
 *  - 넣을 칸에 원래 있던 글이 다른 칸 이름이고 채우면 그 이름이 지워지면 labelCells: 칸 찾기가 옆 칸 이름을 기존 값으로 잡아
 *    ("연락처" 기존 값 "국적") 값이 그 이름 칸을 지웠다(법령 서식 249개에서 134칸).
 *  서식함·AI 칸 채우기(template_fill)와 명부로 여러 장(planMerge)도 places 없이 이것으로 채운다 */
export async function fillPlaced(src: ArrayBuffer, values: Record<string, string>, places?: FillPlaces, signal?: AbortSignal, locked?: Set<string>) {
  const byKey = new Map(Object.keys(values).map((l) => [normLabel(l), l]));
  const sent = { ...values };
  const misplaced: string[] = [];
  const labelCells: Array<{ key: string; label: string }> = [];
  let before: Awaited<ReturnType<typeof readBack>> | null = null;
  let labels = new Set<string>();
  let valueLabels = new Set<string>();
  // 값이 든 문서(작년 신청서)를 양식으로 쓴 명부·서식 채우기: "성명 | 이가람"·"직위 | 과장" 의 값도 이름 꼴이라 빈 양식과 같이 보면 그 열이 다 빠진다
  // (앞 사람 값을 넣은 서식 39개에서 91열 중 17열). 사람 값이 있는 문서면 확실한 이름표(isPrintedLabel)만 막는다
  let used = false;
  const original = async () => {
    if (before) return before;
    before = await readBack(src);
    labels = new Set(before.fields.map((x) => normLabel(x.label)));
    // 칸 찾기가 옆 칸 이름을 기존 값으로 잡은 글("연락처" 기존 값 "국적": "국적"은 칸 목록에 이름으로 없다)
    valueLabels = new Set(before.fields.filter((x) => isLabelCell(x.value)).map((x) => normLabel(x.value)));
    used = !places && before.fields.some((x) => holdsPerson(x.label, x.value));
    return before;
  };
  const atLabel = (key: string, raw: string) => {
    const label = raw.replace(/\s+/g, ' ').trim();
    labelCells.push({ key, label: label.length > 60 ? `${label.slice(0, 60)}…` : label });
    delete sent[key];
  };
  let checked = await fillChecked(src, sent, signal, locked);
  for (let round = 0; round < 5; round++) {
    signal?.throwIfAborted();
    let dropped = false;
    let after: string[][][] | null = null;
    for (const w of checked.fill.warnings ?? []) {
      const [, key, t, r, c] = KEPT_LABEL.exec(w) ?? [];
      if (!key || !(key in sent)) continue;
      atLabel(key, (await original()).tables[+t]?.[+r]?.[+c] ?? '');
      dropped = true;
    }
    for (const f of checked.fill.filled) {
      const name = f.key ? byKey.get(f.key) : undefined;
      if (!f.target || !name || !(name in sent)) continue;
      const at = places?.[name];
      if (at?.length && !onPlace(f.target, at)) {
        misplaced.push(name);
        delete sent[name];
        dropped = true;
        continue;
      }
      const before = await original();
      const { table: t, row: r, col: c } = f.target;
      const raw = before.tables[t]?.[r]?.[c] ?? '';
      const was = normLabel(raw);
      if (!was || was === f.key || was === normLabel(f.label) || (VALUE_SLOT.test(was) && raw.trim() !== '제호')) continue; // 붙여 쓴 "제호"는 신문 등록 서식의 이름 칸
      // 기존 값으로 잡힌 이름 꼴 글은 칸 이름 자리일 때만 칸 이름으로 본다: 바로 오른쪽 칸이 비었거나("국적 | (빈칸)"),
      // 넣으려는 칸의 이름 칸이 여러 열에 걸친 글 칸이다("연락처       | 국적": 이름 뒤 빈 자리에 적는 칸). "담당자 | 이가람" 의 이름은 값이다
      const next = c + (before.spans[t]?.[r]?.[c] ?? 1);
      const beside = next < (before.tables[t]?.[r]?.length ?? 0) && !squashed(before.tables[t][r][next]);
      const own = before.fields.find((x) => x.table === t && x.row === r && normLabel(x.label) === normLabel(f.label));
      const wide = !!own && (before.spans[t]?.[own.row]?.[own.col] ?? 1) >= 3;
      // 줄 끝 칸은 오른쪽이 없고 이름 칸이 두 열이면 둘 다 아니다: 글이 이름표뿐이면("전화번호 | 주민등록번호(법인의 경우 법인등록번호)") 자리와
      // 상관없이 이름으로 본다(전화번호 값이 그 이름을 지우고 "다시 읽어 확인함"이었다). "성명 : (서명 또는 인)" 에 들어간 직위도
      const other = asksOther(name, raw);
      const printed = isPrintedLabel(raw);
      if (!other && !printed && (used || (!labels.has(was) && !(valueLabels.has(was) && (beside || wide))))) continue;
      // 그 이름이 채운 뒤에도 칸에 남았으면 지운 것이 아니다("주소 | (전화번호: )" 칸에 주소를 앞에 넣는 것, "(서명 또는 인)" 앞에 이름)
      after ??= (await readBack(checked.fill.buffer)).tables;
      const now = after[f.target.table]?.[f.target.row]?.[f.target.col] ?? '';
      if (other || !(printed ? keepsLabel(raw, now) : normLabel(now).includes(was))) {
        atLabel(name, raw);
        dropped = true;
      }
    }
    if (!dropped) break;
    signal?.throwIfAborted();
    checked = await fillChecked(src, sent, signal, locked);
  }
  return { ...checked, misplaced, labelCells };
}

/** 서식에 글자로 적은 변수와, 이름표로 채우지 않을 칸 이름 (변수가 없는 서식은 둘 다 비어 있다) */
export async function varsOf(src: ArrayBuffer): Promise<{ vars: DocVars; locked: Set<string> }> {
  const vars = await docVars(src);
  return { vars, locked: anyVar(vars) ? lockedLabels(await readBack(src), vars, normLabel) : new Set() };
}

/** 칸마다 표 번호(채우기 결과 target 과 같은 차례). 칸 찾기를 표마다 따로 돌려 전체 칸 목록과 차례대로 맞춘다
 *  (못 맞춘 칸·표 밖 본문 칸은 없음). 표가 여럿인 서식에서 다른 표의 같은 행 칸에 들어간 값을 가린다 */
function withTables(blocks: IRBlock[], fields: FormFieldSchema[]): SchemaField[] {
  const out: Array<number | undefined> = fields.map(() => undefined);
  let j = 0;
  eachTable(blocks, (b, t) => {
    const lone: IRBlock = { ...b, table: { ...b.table!, cells: b.table!.cells.map((row) => row.map((c) => (c ? { ...c, blocks: undefined } : c))) } };
    for (const p of extractFormSchema([lone]).fields) {
      const k = fields.findIndex((f, i) => i >= j && out[i] === undefined && f.label === p.label && f.row === p.row && f.col === p.col);
      if (k < 0) continue;
      out[k] = t;
      j = k + 1;
    }
  });
  return fields.map((f, i) => (out[i] === undefined ? f : { ...f, table: out[i] }));
}

export async function formSchema(params: FormSchemaParams, signal?: AbortSignal): Promise<FormSchemaRpcResult> {
  const { input_path, pages, include_doc } = params;
  // 로그에는 파일 이름만 (MCP 엔진의 stderr 는 AI 프로그램 로그에 남는다: 폴더 이름에 부서·사람 이름이 든다)
  logger.info(`[form_schema] 시작: ${basename(input_path)}`);
  signal?.throwIfAborted();

  const buffer = await readFile(input_path);
  signal?.throwIfAborted();

  // 양식 칸은 원본 표 구조로 읽는다 (다른 양식 경로의 keepLayout 과 같다). 보이지 않는 틀 표를 풀면 "성명·작성일자" 칸을 못 찾았다(kordoc 4.25.35)
  // 표 오른쪽 끝의 빈 입력 칸도 지킨다(keepTrailingEmptyCols): 잘리면 "성명 | (빈칸) / 주소 | (빈칸)" 양식의 칸이 0개로 나왔다
  // 큰 문서(풀린 XML 30MB~, 큰 PDF)는 작업자에서 읽는다(parseBytes): 여기서 kordoc parse 를 바로 불러 2만 행 표 문서(XML 66MB)의
  // 칸 찾기가 엔진 스레드를 1.7초 멈췄다
  const result = await parseBytes(buffer, { pages: pages?.trim() ? kordocPages(pages) : undefined, layoutTables: 'keep', keepTrailingEmptyCols: true }, undefined, signal);
  if (!result.success) {
    return { success: false, fields: [], confidence: 0, fillable: false, error: result.error };
  }

  const raw = extractFormSchema(result.blocks);
  const schema = { ...raw, fields: withTables(result.blocks, raw.fields).filter((f) => !isHeaderField(f.label, f.value)) };
  const hwpx = isZip(buffer) && result.fileType === 'hwpx';
  if (hwpx) {
    // 끝이 잘린 HWPX(메일 첨부가 덜 받아짐)도 본문은 읽혀 칸을 찾지만, 채우기는 묶음 목록을 읽다 늘 손상 오류였다: 칸 찾기에서 같은 오류로 알린다
    const broken = await JSZip.loadAsync(buffer).then(() => '', (e: unknown) => errorText(toUserError(e)));
    if (broken) return { success: false, fields: [], confidence: 0, fillable: false, error: broken };
  }
  let lists: VarList[] = [];
  if (hwpx) {
    const src = toArrayBuffer(buffer);
    const { vars, locked } = await varsOf(src);
    if (anyVar(vars)) {
      const bare = (name: string): SchemaField => ({ label: name, value: '', row: -1, col: -1, type: inferFieldType(name, ''), empty: true });
      // 변수 서식에 누름틀이 섞여 있으면 누름틀도 칸으로 보인다 (이름이 같은 칸·변수가 있으면 그것 하나로)
      const shown = placeVars(schema.fields, vars, (f) => locked.has(normLabel(f.label)), ({ name, kind }) => ({ ...bare(name), ...(kind === 'check' ? { type: 'checkbox' as const } : {}), var: kind }));
      const click = (await extractClickHereFields(src)).filter((f, i, all) => all.findIndex((g) => g.name === f.name) === i && !shown.some((s) => normLabel(s.label) === normLabel(f.name)));
      schema.fields = [...shown, ...click.map((f) => ({ ...bare(f.name), value: f.value ?? '', empty: !(f.value ?? '').trim() }))];
      lists = vars.lists;
    }
  }
  const out: FormSchemaRpcResult = {
    success: true,
    fields: schema.fields,
    ...(lists.length ? { lists } : {}),
    confidence: schema.confidence,
    fillable: hwpx,
    stamp: stampOf(buffer),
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
  /** 목록 이름 → 줄들 (form_schema lists) */
  rows?: VarRows;
  /** 미지정 시 설정 출력 폴더 → 원본 폴더, 파일명 `{stem}_채움.hwpx` */
  output_path?: string;
  /** true면 저장 없이 결과 바이트만 반환 (미리보기 갱신용) */
  dry_run?: boolean;
  /** 응답에 채워진 문서 base64 동봉 (기본 true — 미리보기 갱신) */
  include_doc?: boolean;
  /** 저장 창에서 바꾸기까지 확인한 자리면 true: 있는 파일을 덮어쓴다. 아니면 (2) 를 붙인다 */
  overwrite?: boolean;
  /** 칸 목록의 자리(보낸 이름마다 그 이름 칸들의 행·열). 주면 다른 줄 칸에 들어간 값은 넣지 않고 misplaced 로 알린다 */
  places?: FillPlaces;
  /** 칸 목록을 읽었을 때의 지문(form_schema stamp). 지금 파일이 다르면 쓰지 않고 FORM_CHANGED_OUTSIDE 로 멈춘다: 창을 연 사이 한글에서
   *  신청인·대리인 구분만 맞바꿔 저장하면 자리(places)는 그대로라 값이 다른 사람 줄에 들어갔다 */
  expect_stamp?: string;
}

export interface FormFillRpcResult {
  success: boolean;
  /** target: 값을 쓴 표 칸 (kordoc fillHwpx filled[].target). source 'clickhere' 는 누름틀 */
  filled: Array<{ label: string; value: string; target?: FillTarget; source?: 'clickhere' | 'var' }>;
  /** 줄을 넣은 목록과 줄 수 */
  filled_lists?: Array<{ name: string; rows: number }>;
  /** 값을 받지 못해 "{{이름}}" 글자가 그대로 남은 변수·목록 이름 */
  left_vars?: string[];
  /** 서식의 변수 표기를 고쳐야 하는 곳 (짝이 없는 "{{#이름}}" 등) */
  var_notes?: string[];
  unmatched: string[];
  /** 같은 이름 칸이 여러 곳이라 남의 칸을 덮지 않으려고 넣지 않은 이름 (fillWithUniqueGuard) */
  rejected: string[];
  /** 다른 이름이 같은 표 칸을 가리켜 뒤 값에 덮인 이름 (filled 에서 뺀다) */
  overwritten?: string[];
  /** 보낸 이름(key)과 다른 이름의 칸(label)에 넣은 값: 그 칸의 글을 지우지 않았고 제 이름 칸이 없을 때만 남긴다 (화면이 자리를 확인하라고 알린다) */
  elsewhere?: Array<{ key: string; label: string }>;
  /** 칸 목록(places)과 다른 줄의 칸에 들어가 넣지 않은 이름 */
  misplaced?: string[];
  /** 넣을 칸에 다른 칸 이름(label)이 적혀 있어 넣지 않은 이름(key) */
  label_cells?: Array<{ key: string; label: string }>;
  /** 선택지 칸을 칸 목록 자리(places) 칸에만 넣고, 같은 이름·같은 선택지 글의 다른 칸(다른 사람 줄)은 그대로 둔 이름 */
  same_elsewhere?: string[];
  /** 같은 이름의 빈칸이 더 있어 앞 칸에만 넣은 이름: 다른 사람의 칸일 수 있어 비워 두고 알린다 */
  same_left?: string[];
  output_path: string;
  /** 저장 창에서 고른 있는 파일을 덮으며 남긴 앞 판 백업 */
  backup_path?: string;
  /** 재파싱 검증: 채움 전→후 diff에서 modified 수 (changes ≥ filled 수 미만이면 정상 범위) */
  verification: { reparse_ok: boolean; changed_blocks: number };
  doc_b64?: string;
  error?: string;
}

export async function formFill(params: FormFillParams, signal?: AbortSignal): Promise<FormFillRpcResult> {
  const { input_path, values, output_path, dry_run, include_doc = true, places } = params;
  const labels = Object.keys(values ?? {});
  const rows = params.rows ?? {};
  if (labels.length === 0 && !Object.keys(rows).length) throw new Error('채울 값이 없습니다 ("values" 비어 있음)');

  logger.info(`[form_fill] 시작: ${basename(input_path)} (${labels.length}개 값)`);
  sendProgress({ current: 0, total: 3, message: '양식을 읽는 중' });
  signal?.throwIfAborted();

  const buffer = await readFile(input_path);
  if (!isZip(buffer)) {
    throw new Error('HWPX 양식만 채울 수 있습니다. HWP 5.x는 HWPX로 변환한 뒤 쓰세요.');
  }
  const stamp = stampOf(buffer);
  if (params.expect_stamp && params.expect_stamp !== stamp) throw new Error(FORM_CHANGED_OUTSIDE);
  signal?.throwIfAborted();

  sendProgress({ current: 1, total: 3, message: '원본 서식 그대로 값을 채우는 중' });
  // 같은 이름이 여러 곳에 있는 칸은 넣지 않고 알린다 (대표자 칸에 다른 사람 값이 들어가는 일을 막는다)
  const src = toArrayBuffer(buffer);
  rememberOriginal(src, stamp);
  // 선택지 칸(□·[ ] 상자만 바꾼 칸 글)은 칸 목록 자리 칸의 상자 글자만 바꾸고, 못 바꾼 것과 나머지는 kordoc 채우기로
  // 글자로 적은 변수("{{성명}}")와 목록은 칸을 다 채운 뒤에 (목록이 표 줄을 늘리면 칸 자리가 어긋난다, vars.ts)
  const { vars, locked } = await varsOf(src);
  const { mine, rest: cells } = splitValues(vars, values ?? {});
  const choices = await fillChoices(src, cells, places, signal);
  signal?.throwIfAborted();
  const rest = Object.fromEntries(Object.entries(cells).filter(([k]) => !choices.filled.some((f) => f.label === k)));
  const placed = await fillPlaced(choices.buffer, rest, places, signal, locked);
  const { elsewhere, misplaced, labelCells } = placed;
  const fill = { ...placed.fill, filled: [...choices.filled, ...placed.fill.filled] };
  const again = sameLeft(fill, Object.keys(rest));
  signal?.throwIfAborted();
  const own = anyVar(vars) ? await fillDocVars(fill.buffer, vars, mine, rows, signal) : null;
  const done = own?.buffer ?? fill.buffer;
  // 예전 판으로 만든 양식에는 version.xml 이 없다 → 채운 문서에는 넣어 둔다
  const filledU8 = new Uint8Array(done);
  const versioned = await withVersionXml(filledU8);
  const filledBuf = Buffer.from(versioned);
  // version.xml 이 이미 있으면 바이트가 같다: 채우기 중에 읽은 것을 다시 쓴다
  const filledAb = versioned === filledU8 ? done : toArrayBuffer(filledBuf);
  // 새 값으로 다시 부른 미리보기가 앞 것을 멈춘다: 다시 읽기(두 번 파싱) 전에 본다
  signal?.throwIfAborted();

  // 재파싱 검증 — 채움 결과가 파싱 가능하고 변경이 채움 범위 안인지 기계 증명
  sendProgress({ current: 2, total: 3, message: '다시 읽어 확인하는 중' });
  let verification = { reparse_ok: false, changed_blocks: -1 };
  /** 채운 문서·원본을 다시 읽은 글 (덮였는지 볼 때 쓴다) */
  let texts: { before: string; after: string } | null = null;
  try {
    // 칸 찾기와 같은 기준(원본 표 구조)으로 견준다. 원본은 채우기에서 읽은 것을 다시 쓴다
    // 변수·목록은 문단과 표 줄을 더하거나 빼므로, 칸만 채운 판까지는 종전대로 견주고 그 뒤는 넣은 글이 다 읽히는지 본다
    const [a, b] = await Promise.all([readBack(src), readBack(own ? fill.buffer : filledAb)]);
    if (a.ok && b.ok) texts = { before: a.markdown, after: b.markdown };
    const diff: DiffResult = a.ok && b.ok ? diffBlocks(a.blocks, b.blocks) : await compare(toArrayBuffer(buffer), toArrayBuffer(filledBuf));
    // 긴 값(800자 넘게)을 넣은 표는 비슷함이 문턱 아래라 "지웠다·새로 넣었다"로 셈된다: 같은 크기 표 짝은 바뀐 것으로 본다
    // (그대로 두면 정상 채움에 "다시 읽어 확인하지 못했습니다"가 떴다)
    const shape = (blk?: IRBlock) => (blk?.type === 'table' && blk.table ? `${blk.table.rows}x${blk.table.cols}` : '');
    const pool = diff.diffs.filter((d) => d.type === 'added').map((d) => shape(d.after));
    let paired = 0;
    for (const d of diff.diffs.filter((x) => x.type === 'removed')) {
      const j = shape(d.before) ? pool.indexOf(shape(d.before)) : -1;
      if (j >= 0) { pool[j] = ''; paired++; }
    }
    verification = {
      reparse_ok: diff.stats.added === paired && diff.stats.removed === paired,
      changed_blocks: diff.stats.modified + paired,
    };
    if (own) {
      const last = await readBack(filledAb);
      const text = squashed(unmarkDoc(last.markdown));
      const more = last.ok ? diffBlocks(b.blocks, last.blocks).stats : null;
      verification = {
        reparse_ok: verification.reparse_ok && last.ok && own.written.every((v) => text.includes(squashed(v))),
        changed_blocks: verification.changed_blocks + (more ? more.modified + more.added + more.removed : 0),
      };
    }
  } catch (e) {
    logger.warn(`[form_fill] 검증 diff 실패: ${e instanceof Error ? e.message : e}`);
  }

  signal?.throwIfAborted();
  let outPath = '';
  let backup: string | undefined;
  if (!dry_run) {
    // 덮어쓰기는 저장 창에서 확인받은 자리만. 양식 원본 자리는 덮지 않는다 (빈 양식을 잃는다)
    const overwrite = params.overwrite === true && !!output_path && !sameFile(output_path, input_path);
    outPath = outputFile({ output_path, source: input_path, name: `${stemOf(input_path)}_채움.hwpx`, overwrite, claim: true });
    // 덮어쓰기를 확인받은 자리도 옆에 다 쓴 뒤 바꿔 넣는다 (쓰다 끊기면 덮던 파일까지 잃는다). 있는 파일이면 편집기 저장과 같은 규칙으로:
    // 읽기 전용이면 거절하고, 앱이 쓴 판이 아니면(다른 사람이 채워 둔 같은 이름 파일) 앞 판을 백업한다
    if (overwrite) backup = await overwriteBacked(outPath, filledBuf);
    // 쓰기가 실패하면 새로 잡아 둔 빈 파일은 지운다(남으면 0바이트 "_채움.hwpx" 가 폴더에 남았다)
    else {
      await atomicWriteFile(outPath, filledBuf).catch(async (err) => { await rm(outPath, { force: true }).catch(() => undefined); throw err; });
      // 저장 창에서 고른 자리에 새로 만든 파일도 앱이 쓴 판으로 적는다 (같은 이름으로 다시 저장할 때 앱이 방금 만든 판을 백업하지 않게)
      if (output_path) await rememberMade(outPath, filledBuf).catch(() => undefined);
    }
  }

  // 두 이름이 같은 표 칸을 가리키면("구분|성명" 표의 줄 이름 "신청인"과 머리 칸 "성명") 뒤에 쓴 값만 남는다:
  // 앞 값도 "채움"으로 알려 사람이 덮인 줄 몰랐다 → 마지막 것만 채움, 앞 것은 덮였다고 따로
  const at = (f: { target?: FillTarget }) => (f.target ? `${f.target.table}:${f.target.row}:${f.target.col}` : '');
  const lastAt = new Map(fill.filled.map((f, i) => [at(f), i]));
  // 같은 칸을 가리켜도 둘 다 들어가는 칸이 있다("주소 | (전화번호: )" 칸에 주소와 전화번호): 다시 읽은 글에 그 값이 원본보다 늘었으면 덮인 것이 아니다
  const countIn = (t: string, v: string) => (v ? squashed(t).split(squashed(v)).length - 1 : 0);
  const kept = (f: { value: string }) => !!texts && !!squashed(f.value) && countIn(texts.after, f.value) > countIn(texts.before, f.value);
  const overwritten = fill.filled.filter((f, i) => at(f) && lastAt.get(at(f)) !== i && !kept(f)).map((f) => f.label);
  // kordoc 4.25.67~ 는 덮인 키를 filled 에서 빼 unmatched 로 보내고 경고로 알린다("입력 \"신청인\" 의 값을 쓴 칸…에 … 다시 써서"):
  // 그 키는 "못 찾음"이 아니라 덮인 것이라 unmatched 에서 빼 overwritten 으로 옮긴다
  for (const w of fill.warnings ?? []) {
    const m = /^입력 "(.+?)" 의 값을 쓴 칸.*다시 써서/.exec(w);
    if (m && !overwritten.includes(m[1])) overwritten.push(m[1]);
  }
  const unmatched = fill.unmatched.filter((l) => !overwritten.includes(l));
  const filledKept = fill.filled.filter((f, i) => !at(f) || lastAt.get(at(f)) === i || kept(f));
  const left = own ? await leftVars(filledAb) : [];
  sendProgress({ current: 3, total: 3, message: `칸 ${filledKept.length + (own?.filled.length ?? 0)}개를 채웠습니다${outPath ? ` → ${basename(outPath)}` : ''}` });
  logger.info(`[form_fill] filled=${fill.filled.length} unmatched=${fill.unmatched.length} verify=${JSON.stringify(verification)}`);

  return {
    success: true,
    filled: [
      ...filledKept.map((f) => ({ label: f.label, value: f.value, ...(f.target ? { target: f.target } : {}), ...(f.source ? { source: f.source } : {}) })),
      ...(own?.filled ?? []).map((f) => ({ ...f, source: 'var' as const })),
    ],
    ...(own?.lists.length ? { filled_lists: own.lists } : {}),
    ...(left.length ? { left_vars: left } : {}),
    ...(own?.notes.length ? { var_notes: own.notes } : {}),
    unmatched,
    ...(overwritten.length ? { overwritten } : {}),
    ...(elsewhere.length ? { elsewhere } : {}),
    ...(misplaced.length ? { misplaced } : {}),
    ...(labelCells.length ? { label_cells: labelCells } : {}),
    ...(choices.elsewhere.length ? { same_elsewhere: choices.elsewhere } : {}),
    ...(again.length ? { same_left: again } : {}),
    rejected: fill.rejected,
    output_path: outPath,
    ...(backup ? { backup_path: backup } : {}),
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
      skipped: result.skipped.map((s) => ({ reason: skipReason(s.reason), detail: s.before ?? s.after })),
      error: result.error ?? '적용 실패',
    };
  }

  const patched = Buffer.from(result.data);
  let outPath = '';
  if (output_path) {
    // 계약대로 있는 파일은 덮지 않는다(같은 이름이면 (2)) — 원본 경로를 주면 원본을 제자리에서 덮어썼다
    outPath = outputFile({ output_path, name: basename(output_path) });
    await atomicWriteFile(outPath, patched);
  }

  return {
    success: true,
    applied: result.applied,
    skipped: result.skipped.map((s) => ({ reason: skipReason(s.reason), detail: s.before ?? s.after })),
    changed_blocks: result.changes?.stats.modified ?? -1,
    output_path: outPath,
    ...(include_doc && patched.length <= MAX_INLINE_DOC_BYTES ? { doc_b64: patched.toString('base64') } : {}),
  };
}

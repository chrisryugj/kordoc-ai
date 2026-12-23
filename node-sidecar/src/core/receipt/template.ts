/** 기관 지출조서 서식 — 표 머리 칸 이름으로 칸마다 넣을 값을 정하고(학습), 서식 사본의 표 줄을 채운다
 *
 * 서식은 HWPX(HWP 는 rhwp 로 서식 그대로 HWPX)로 앱 데이터 receipt/template.hwpx 에 사본을 두고, 원본은 건드리지 않는다.
 * 표 찾기: 문서의 표(칸 속 표까지) 가운데 머리 칸 이름이 가장 많이 맞는 줄이 있는 표. 대응표는 설정 receipt.columns.
 * 채우기: 머리줄 아래 빈 줄(연번 숫자만 있는 줄 포함)에 차례로, 모자라면 마지막 빈 줄을 복제해 더하고(rowAddr·rowCnt·표 높이 맞춤),
 * 합계 줄이 있으면 금액 칸에 합. 제목·결재란·서명란 등 나머지는 그대로.
 */

import { existsSync, mkdirSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import JSZip from 'jszip';
import { buildParagraphSplices, applySplices, scanSectionXml, type ScanCell, type ScanTable, type SpliceEdit } from 'kordoc';
import type { ReceiptColumn, ReceiptTemplateInfo } from '../../types/rpc-contract.js';
import { dataDir, getSettings, updateSettings } from '../../infra/config.js';
import { aiConfigured, ask, parseJsonLoose } from '../../infra/llm/index.js';
import { logger } from '../../infra/logger.js';
import { DOC_TEXT_IS_DATA } from '../ai/prompts.js';
import { aiErrorText } from '../errors.js';
import { atomicWriteFile } from '../files/io.js';
import { entryText } from '../files/zip-read.js';
import { sampleBytes } from '../style/extract.js';

export const FIELDS: ReceiptColumn[] = ['seq', 'date', 'vendor', 'brn', 'purpose', 'amount', 'supply', 'vat', 'payment', 'approval', 'owner', 'address', 'note'];

/** 머리 칸 이름 → 값 (공백·괄호 속 단위를 뺀 이름으로, 먼저 같은 것 다음 포함) */
const SYNONYMS: Array<[ReceiptColumn, string[]]> = [
  ['seq', ['연번', '번호', '순번', '순', 'no', '일련번호']],
  ['brn', ['사업자등록번호', '사업자번호', '등록번호']],
  ['date', ['지출일자', '지출일', '일자', '날짜', '거래일', '거래일자', '사용일', '사용일자', '집행일', '집행일자', '결제일', '결제일자', '구입일', '구입일자', '연월일', '년월일', '지급일', '지급일자']],
  ['vendor', ['거래처', '거래처명', '상호', '상호명', '지급처', '업체', '업체명', '가맹점', '가맹점명', '사용처', '판매처', '채주', '구입처']],
  ['supply', ['공급가액', '공급가']],
  ['vat', ['부가세', '부가가치세', '세액']],
  ['amount', ['금액', '지출액', '지출금액', '합계금액', '결제금액', '사용금액', '집행액', '집행금액', '총액', '청구금액', '구입금액', '지급액', '지급금액']],
  ['purpose', ['적요', '내역', '품명', '품목', '내용', '사용내역', '지출내역', '용도', '사용목적', '지출내용', '구입내역', '사용용도']],
  ['payment', ['결제방법', '지급방법', '결제수단', '지급수단', '결제구분', '지출방법', '카드현금']],
  ['approval', ['승인번호']],
  ['owner', ['대표자', '대표자명']],
  ['address', ['주소', '소재지', '사업장소재지']],
  ['note', ['비고', '참고']],
];

export const headerKey = (s: string) => s.toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/[\s·/,.:]/g, '');

export function fieldOf(header: string): ReceiptColumn | '' {
  const k = headerKey(header);
  if (!k) return '';
  for (const [f, names] of SYNONYMS) if (names.includes(k)) return f;
  // 포함으로 맞출 때 '번호'만으로는 연번이 아니다 (카드승인번호·전화번호·계좌번호 칸에 연번이 들어간다)
  for (const [f, names] of SYNONYMS) if (names.some((n) => n.length >= 2 && n !== '번호' && n !== 'no' && k.includes(n))) return f;
  return '';
}

const TOTAL_CELL = /^(합\s*계|총\s*계|계|소\s*계|총\s*액)$/;
/** 합계 줄 이름: 빈칸·괄호 덧말을 빼고 본다("총합계"·"합 계 (원)"·"합계금액"). 못 알아보면 빈 서식은 합계가 비고 지난 조서는 합계 줄 이름까지 지웠다 */
const isTotalCell = (x: string) => TOTAL_CELL.test(x) || /^(총)?(합계|총계|계|소계|총액)(금액)?$/.test(x.replace(/\([^)]*\)|（[^）]*）/g, '').replace(/\s+/g, ''));
const cellText = (c: ScanCell) => c.paragraphs.map((p) => p.text).join(' ').trim();

interface Located {
  section: string;
  sectionIndex: number;
  xml: string;
  table: ScanTable;
  /** 머리줄 (rows 차례) */
  header: number;
  /** 머리 칸 (colAddr 차례) */
  heads: Array<{ col: number; text: string; thousands?: boolean }>;
}

function allTables(tables: ScanTable[], out: ScanTable[] = [], depth = 0): ScanTable[] {
  if (depth > 8) return out;
  for (const t of tables) {
    out.push(t);
    for (const row of t.rows) for (const c of row) allTables(c.tables, out, depth + 1);
  }
  return out;
}

async function sections(zip: JSZip): Promise<Array<{ name: string; index: number; xml: string }>> {
  const names = Object.keys(zip.files).filter((n) => /[Ss]ection\d+\.xml$/i.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/i)?.[1] ?? 0) - Number(b.match(/(\d+)\.xml$/i)?.[1] ?? 0));
  // 상한을 세며 푼다: 받은 서식이 압축 폭탄이면 끝까지 풀어 엔진 메모리가 폭주했다 (files/zip-read)
  return Promise.all(names.map(async (name, index) => ({ name, index, xml: (await entryText(zip, name)) ?? '' })));
}

/** 머리 칸 이름이 가장 많이 맞는 표·줄 (두 칸 이상). 없으면 칸 이름이 낯선 서식도 쓰게(AI·사용자가 대응표를 고른다)
 *  짧은 이름이 네 칸 넘게 꽉 찬 줄 아래에 줄이 더 있는 첫 표 (결재란 세 칸 표는 빠진다).
 *  strict: 칸 이름이 맞는 표만 (그때그때 고른 서식: 칸만 있는 지급조서의 정보 표를 영수증 표로 잡지 않게) */
async function locate(zip: JSZip, strict = false): Promise<Located | null> {
  let best: (Located & { score: number }) | null = null;
  let loose: Located | null = null;
  for (const s of await sections(zip)) {
    const scan = scanSectionXml(s.xml, s.index);
    for (const table of allTables([...scan.tables, ...scan.orphanTables])) {
      table.rows.slice(0, 8).forEach((_row, header) => {
        const heads = leafHeads(table, header);
        // 고른 서식에서는 라벨과 빈칸이 번갈아 있는 줄(| 지급처 |  | 지급일 |  |)은 칸 머리가 아니라 라벨 칸이다: 영수증 표로 잡으면 라벨 자리에 값이 들어갔다
        if (strict && heads.filter((h) => !h.text).length * 2 >= heads.filter((h) => h.text).length) return;
        const score = new Set(heads.map((h) => fieldOf(h.text)).filter((f) => f && f !== 'seq' && f !== 'note')).size;
        if (score >= 2 && (!best || score > best.score)) best = { section: s.name, sectionIndex: s.index, xml: s.xml, table, header, heads, score };
        if (!loose && header < 3 && header + 1 < table.rows.length && heads.length >= 4 && heads.every((h) => h.text && h.text.length <= 15 && !/^\d+$/.test(h.text))) {
          loose = { section: s.name, sectionIndex: s.index, xml: s.xml, table, header, heads };
        }
      });
    }
  }
  return best ?? (strict ? null : loose);
}

/** 그때그때 고른 서식(지급조서 등)의 영수증 표 칸 대응표 (칸 이름으로만, 같은 값은 앞 칸만). 영수증 표가 없으면 null */
export async function formColumns(bytes: Uint8Array): Promise<Array<{ header: string; field: ReceiptColumn | '' }> | null> {
  const at = await locate(await JSZip.loadAsync(bytes), true);
  if (!at) return null;
  const seen = new Set<string>();
  return at.heads.map((h) => {
    let field = fieldOf(h.text);
    if (field && seen.has(field)) field = '';
    if (field) seen.add(field);
    return { header: h.text, field };
  });
}

/** 윗칸이 천원 단위인 갈린 머리 칸 이름 (아랫칸 이름에는 단위가 없다) */
export async function thousandsHeads(src: string | Uint8Array, strict = false): Promise<Set<string>> {
  const at = await locate(await openTemplate(src), strict);
  return new Set(at ? at.heads.filter((h) => h.thousands).map((h) => h.text) : []);
}

/** 영수증 표 안의 모든 칸 글 (머리·합계 줄 이름 등). 표 밖 칸 채우기가 이 이름의 칸을 건드리지 않게 막는다 */
export async function receiptTableLabels(src: string | Uint8Array, strict = false): Promise<string[]> {
  const at = await locate(await openTemplate(src), strict);
  return at ? [...new Set(at.table.rows.flatMap((row) => row.map(cellText)).filter(Boolean))] : [];
}

/** 서식: 등록한 사본 경로 또는 그때그때 고른 서식의 바이트(HWPX) */
const openTemplate = async (src: string | Uint8Array) => JSZip.loadAsync(typeof src === 'string' ? await readFile(src) : src);

/** 머리 칸: 머리가 두 줄이면(금액 칸이 공급가액·부가세·합계금액으로 갈림) 아랫줄 칸으로.
 *  윗줄만 보면 영수증 합계가 "금액" 아래 첫 칸(공급가액)에 들어가고 합계금액 칸은 비었다 */
function leafHeads(t: ScanTable, header: number): Array<{ col: number; text: string; thousands?: boolean }> {
  const next = t.rows[header + 1] ?? [];
  const split = t.rows[header].filter((c) => (c.colSpan || 1) > 1 && (c.rowSpan || 1) === 1);
  const under = (n: ScanCell, c: ScanCell) => (n.colAddr ?? 0) >= (c.colAddr ?? 0) && (n.colAddr ?? 0) < (c.colAddr ?? 0) + (c.colSpan || 1);
  // 아랫줄이 갈린 머리인가: 그 줄 칸이 모두 갈린 머리 칸 아래에 있고, 두 칸 이상으로 갈린 머리가 있다.
  // 자료 줄(지난달 조서)·세로로 합친 비고 칸("일괄") 줄은 다른 열에도 칸이 있어, 그 글이 머리 이름("적요"·"비고")을 밀어냈다
  const twoRow = next.length > 0 && next.every((n) => split.some((c) => under(n, c))) && split.some((c) => next.filter((n) => under(n, c)).length > 1);
  const out: Array<{ col: number; text: string; thousands?: boolean }> = [];
  for (const c of t.rows[header]) {
    const col = c.colAddr ?? 0;
    const subs = twoRow && split.includes(c) ? next.filter((n) => under(n, c) && cellText(n)) : [];
    // 윗칸 "금액(단위: 천원)" 아래 갈린 칸(부가세·합계금액)도 천원 단위다: 아랫칸 이름만 보면 51,700 이 그대로 들어갔다(51.7)
    const unit = /천\s*원/.test(cellText(c));
    if (subs.length) out.push(...subs.map((n) => ({ col: n.colAddr ?? 0, text: cellText(n), ...(unit ? { thousands: true } : {}) })));
    else out.push({ col, text: cellText(c) });
  }
  return out.sort((a, b) => a.col - b.col);
}

/** 머리가 차지하는 줄 수 (세로로 합친 머리 칸·아랫줄로 갈린 머리 칸) */
function headDepth(t: ScanTable, header: number): number {
  const split = t.rows[header].some((c) => (c.colSpan || 1) > 1 && (c.rowSpan || 1) === 1) && leafHeads(t, header).length > t.rows[header].length;
  return Math.max(split ? 2 : 1, ...t.rows[header].map((c) => c.rowSpan || 1));
}

/** 빈 줄에 인쇄된 자리 글(". ."·"원"·"년 월 일"): 숫자 없이 점·단위만 있으면 빈 칸이다. 글로 보면 그 줄을 빈 줄로 보지 않아
 *  머리줄 사본에 영수증을 넣고 인쇄된 빈 줄은 아래에 남아 연번이 1·2·1·2 가 됐다 */
const PLACEHOLDER = /^[\s.·:/~()\-원년월일시분개건]*$/;
/** 빈 줄인지 볼 칸 글: 세로로 합친 칸(비고 "일괄")은 그 줄의 글이 아니다. 연번 숫자만 있어도 빈 줄 */
const ownTexts = (row: ScanCell[]) => row.map((c) => ((c.rowSpan || 1) > 1 ? '' : cellText(c))).filter((x, k) => x && !PLACEHOLDER.test(x) && !(k === 0 && /^\d{1,3}\.?$/.test(x)));

/** 머리줄 아래의 빈 줄(연번 숫자만 있어도 빈 줄)·적혀 있는 줄과 합계 줄 */
function bodyRows(t: ScanTable, header: number): { blank: number[]; filled: number[]; total: number } {
  const span = headDepth(t, header);
  const blank: number[] = [];
  const filled: number[] = [];
  let total = -1;
  for (let i = header + span; i < t.rows.length; i++) {
    const texts = t.rows[i].map(cellText);
    if (texts.some(isTotalCell)) { if (total < 0) total = i; continue; }
    const rest = ownTexts(t.rows[i]);
    (rest.length ? filled : blank).push(i);
  }
  // 합계가 아래(빈 줄 뒤)에 있으면 그 밑의 빈 줄은 서식의 여백·서명 줄: 영수증은 합계 위에만
  const above = (rows: number[]) => (total >= 0 && rows.some((r) => r < total) ? rows.filter((r) => r < total) : rows);
  return { blank: above(blank), filled: above(filled), total };
}

/** 채울 줄 = 빈 줄 + 지난번에 채운 자료 줄(금액 칸, 없으면 일자 칸에 숫자가 있는 줄. 서명·안내 줄은 숫자가 없어 빠진다).
 *  합계가 채울 줄 아래에 있으면 합계 위의 줄만 (bodyRows 와 같은 규칙) */
function fillRows(at: Located, fields: string[]): { rows: number[]; old: Set<number>; total: number } {
  const t = at.table;
  const { total } = bodyRows(t, at.header);
  const span = headDepth(t, at.header);
  const blankAll: number[] = [];
  const old = new Set<number>();
  const k = fields.includes('amount') ? fields.indexOf('amount') : fields.indexOf('date');
  const col = k >= 0 ? at.heads[k]?.col : undefined;
  for (let i = at.header + span; i < t.rows.length; i++) {
    if (i === total) continue;
    const texts = t.rows[i].map(cellText);
    if (texts.some(isTotalCell)) continue;
    const c = col === undefined ? undefined : cellAt(t.rows[i], col);
    // 머리 칸 둘 이상에 걸쳐 가로로 합친 칸이 있는 줄(표 맨 아래 합친 빈 줄)은 채울 줄이 아니다: 연번만 들어가고 값이 빠졌다
    const across = t.rows[i].some((cell) => at.heads.filter((h) => h.col >= (cell.colAddr ?? -1) && h.col < (cell.colAddr ?? -1) + (cell.colSpan || 1)).length > 1);
    if (!ownTexts(t.rows[i]).length) { if (!across) blankAll.push(i); }
    else if (c && /\d/.test(cellText(c))) old.add(i);
  }
  let rows = [...blankAll, ...old].sort((a, b) => a - b);
  if (total >= 0 && rows.some((r) => r < total)) rows = rows.filter((r) => r < total);
  return { rows, old, total };
}

const empty = (): ReceiptTemplateInfo => ({ name: '', columns: [], rows: 0, total_row: false, saved: false, warnings: [] });

async function aiColumns(headers: string[], signal: AbortSignal): Promise<Array<ReceiptColumn | ''>> {
  const system = `지출조서 표의 칸 이름마다 넣을 값을 고르세요. 고를 수 있는 값: ${FIELDS.join(', ')} (seq=연번, date=지출일자, vendor=거래처, brn=사업자등록번호, purpose=적요·품목, amount=금액, supply=공급가액, vat=부가세, payment=결제방법, approval=승인번호, owner=대표자, address=주소, note=비고). 맞는 것이 없으면 "". JSON 으로만: {"fields":["…"]} (칸 차례·개수 그대로)`;
  // 머리 칸 이름은 서식 문서의 글이다 (97차 k42)
  const { text } = await ask({ system: `${system}\n${DOC_TEXT_IS_DATA}`, messages: [{ role: 'user', content: JSON.stringify({ headers }) }], json: true, signal, stream: false });
  const out = parseJsonLoose<{ fields?: unknown[] } | null>(text)?.fields ?? [];
  return headers.map((_, i) => (FIELDS.includes(out[i] as ReceiptColumn) ? (out[i] as ReceiptColumn) : ''));
}

const templateDir = () => join(dataDir(), 'receipt');

/** 서식 읽기 → 대응표 (save 면 사본·설정 저장) */
export async function templateLearn(p: { path: string; save?: boolean; ai?: boolean }, signal: AbortSignal): Promise<ReceiptTemplateInfo> {
  const bytes = await sampleBytes(p.path, signal);
  const zip = await JSZip.loadAsync(bytes);
  const at = await locate(zip);
  if (!at) throw new Error('서식에서 지출조서 표를 찾지 못했습니다. 표 머리에 지출일자·거래처·금액 같은 칸 이름이 있는 한글 서식을 넣으세요.');
  const info: ReceiptTemplateInfo = { ...empty(), name: basename(p.path) };
  info.columns = at.heads.map((h) => {
    const field = fieldOf(h.text);
    return { header: h.text, field, by: field ? 'rule' : 'none' };
  });
  // 같은 값이 두 칸에 맞으면 앞 칸만
  const seen = new Set<string>();
  for (const c of info.columns) {
    if (!c.field) continue;
    if (seen.has(c.field)) { c.field = ''; c.by = 'none'; } else seen.add(c.field);
  }
  const missing = info.columns.filter((c) => c.by === 'none' && c.header);
  if (missing.length && p.ai && aiConfigured()) {
    try {
      const got = await aiColumns(info.columns.map((c) => c.header), signal);
      info.columns.forEach((c, i) => { if (c.by === 'none' && got[i] && !seen.has(got[i])) { c.field = got[i]; c.by = 'ai'; seen.add(got[i]); } });
    } catch (err) {
      if (signal.aborted) throw err;
      info.warnings.push(`AI가 칸을 맞추지 못했습니다: ${aiErrorText(err)}`);
    }
  }
  const body = bodyRows(at.table, at.header);
  info.rows = body.blank.length;
  info.total_row = body.total >= 0;
  if (!seen.has('amount')) info.warnings.push('금액 칸을 찾지 못했습니다. 아래에서 금액을 넣을 칸을 고르세요.');
  if (p.save) {
    mkdirSync(templateDir(), { recursive: true });
    const dest = join(templateDir(), 'template.hwpx');
    // 앞서 넣은 서식을 바꿀 때 덮는다: 쓰다 끊기면 앞 서식까지 잃지 않게
    await atomicWriteFile(dest, bytes);
    await updateSettings({ receipt: { template_path: dest, template_name: info.name, columns: info.columns } });
    info.saved = true;
    info.template_path = dest;
  }
  return info;
}

export function templateGet(): ReceiptTemplateInfo | null {
  const r = getSettings().receipt;
  if (!r?.template_path) return null;
  return { ...empty(), name: r.template_name, columns: r.columns as ReceiptTemplateInfo['columns'], saved: true, template_path: r.template_path,
    warnings: existsSync(r.template_path) ? [] : ['서식 사본이 지워졌습니다. 서식을 다시 넣으세요.'] };
}

export async function templateSet(fields: Array<ReceiptColumn | ''>): Promise<ReceiptTemplateInfo> {
  const cur = templateGet();
  if (!cur) throw new Error('등록한 지출조서 서식이 없습니다. 서식을 먼저 넣으세요.');
  const columns = cur.columns.map((c, i) => {
    const f = fields[i] ?? c.field;
    const field = FIELDS.includes(f as ReceiptColumn) ? f : '';
    return { header: c.header, field, by: field === c.field ? c.by : 'user' as const };
  });
  await updateSettings({ receipt: { columns } });
  return { ...cur, columns };
}

export async function templateClear(): Promise<boolean> {
  const r = getSettings().receipt;
  if (r?.template_path && r.template_path.startsWith(templateDir())) await rm(r.template_path, { force: true });
  await updateSettings({ receipt: { template_path: '', template_name: '', columns: [] } });
  return true;
}

// ── 채우기 ──

/** 칸 여는 태그 자리부터 짝 맞는 칸 닫는 태그 끝까지 (칸 안 표의 칸은 깊이로 건너뛴다) */
function tcEnd(xml: string, start: number): number {
  const re = /<(\/?)(?:\w+:)?tc\b[^>]*>/g;
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    if (m[1]) { if (--depth === 0) return m.index + m[0].length; } else if (!m[0].endsWith('/>')) depth++;
  }
  return xml.length;
}

/** 줄 XML 의 맨 바깥 칸들 (자기 cellAddr 는 칸 끝 쪽에 있어 마지막 것) */
function topCells(rowXml: string): Array<{ start: number; col: number }> {
  const out: Array<{ start: number; col: number }> = [];
  const re = /<(?:\w+:)?tc\b[^>]*>/g;
  for (let m = re.exec(rowXml); m; m = re.exec(rowXml)) {
    const end = tcEnd(rowXml, m.index);
    const cols = [...rowXml.slice(m.index, end).matchAll(/\bcolAddr="(\d+)"/g)];
    out.push({ start: m.index, col: Number(cols.at(-1)?.[1] ?? 0) });
    re.lastIndex = end;
  }
  return out;
}

/** 줄 r 에 없는 열 칸(위에서 세로로 합친 칸이 덮는 열)을 한 줄짜리 빈 칸으로: 그 합친 칸의 XML 을 본뜬다 */
function coverCells(xml: string, t: ScanTable, r: number, cols: number[]): Array<{ col: number; xml: string }> {
  const out: Array<{ col: number; xml: string }> = [];
  for (const col of cols) {
    if (cellAt(t.rows[r], col)) continue;
    const top = t.rows.slice(0, r).flat().find((c) => c.colAddr === col && (c.rowAddr ?? 0) + (c.rowSpan || 1) > (t.rows[r][0]?.rowAddr ?? r));
    const addr = top?.addrTagRange;
    if (!addr) continue;
    // 그 칸을 품은 여는 태그: 가까운 것부터 거꾸로 보며 닫는 태그가 cellAddr 뒤에 오는 것
    let start = -1;
    for (let p = xml.lastIndexOf('tc', addr.start); p > 0; p = xml.lastIndexOf('tc', p - 1)) {
      const open = xml.lastIndexOf('<', p);
      if (/^<(?:\w+:)?tc\b/.test(xml.slice(open, p + 3)) && tcEnd(xml, open) > addr.end) { start = open; break; }
    }
    if (start < 0) continue;
    const rowH = /<(?:\w+:)?cellSz\b[^>]*\bheight="(\d+)"/.exec(xml.slice(t.rowRanges[r].start, t.rowRanges[r].end))?.[1];
    // 칸 크기·자리 태그는 그 칸의 cellAddr 부터 (앞쪽 글 칸 안 표의 cellSpan·cellAddr 를 고치면 바깥 칸은 여러 줄 합친 채 남았다)
    const cell = xml.slice(start, addr.start).replace(/(<(?:\w+:)?t\b[^>/]*>)[\s\S]*?(<\/(?:\w+:)?t>)/g, '$1$2') + xml.slice(addr.start, tcEnd(xml, start))
      .replace(/(<(?:\w+:)?cellSpan\b[^>]*?\browSpan=")\d+(")/, '$11$2')
      .replace(/(<(?:\w+:)?cellAddr\b[^>]*?\browAddr=")\d+(")/, `$1${t.rows[r][0]?.rowAddr ?? r}$2`)
      .replace(/(<(?:\w+:)?cellSz\b[^>]*?\bheight=")\d+(")/, rowH ? `$1${rowH}$2` : '$&');
    out.push({ col, xml: cell });
  }
  return out;
}

/** 표 줄 r 을 k 번 복제해 줄 after(기본 r) 바로 뒤에 넣는다: 아래 줄의 rowAddr·표 rowCnt·표 높이를 맞춘다.
 *  extra: 복제본에 더할 칸 (세로로 합친 칸이 덮어 그 줄에 없는 열) */
function insertRows(xml: string, t: ScanTable, r: number, k: number, after = r, extra: Array<{ col: number; xml: string }> = []): string {
  const range = t.rowRanges[r];
  let rowXml = xml.slice(range.start, range.end);
  if (extra.length) {
    const cells = topCells(rowXml);
    const close = rowXml.lastIndexOf('</');
    // 오른쪽 열부터 넣어 앞 자리가 밀리지 않게 (같은 자리면 왼쪽 열이 앞에 온다)
    for (const e of [...extra].sort((a, b) => b.col - a.col)) {
      const at = cells.find((c) => c.col > e.col)?.start ?? close;
      rowXml = rowXml.slice(0, at) + e.xml + rowXml.slice(at);
    }
  }
  const shift = (s: string, by: number) => s.replace(/(<(?:\w+:)?cellAddr\b[^>]*?\browAddr=")(\d+)(")/g, (_m, a, n, b) => `${a}${Number(n) + by}${b}`);
  // 줄 사본은 바깥 칸마다 제 cellAddr(칸 끝 쪽의 마지막 것)만 옮긴다: 칸 안 표의 줄 번호까지 밀면 그 표가 깨졌다
  const shiftRow = (row: string, by: number) => {
    let out = '';
    let i = 0;
    const re = /<(?:\w+:)?tc\b[^>]*>/g;
    for (let m = re.exec(row); m; m = re.exec(row)) {
      const end = tcEnd(row, m.index);
      const chunk = row.slice(m.index, end);
      const own = [...chunk.matchAll(/<(?:\w+:)?cellAddr\b[^>]*?\browAddr="\d+"/g)].at(-1);
      out += row.slice(i, m.index) + (own ? chunk.slice(0, own.index) + shift(own[0], by) + chunk.slice(own.index! + own[0].length) : chunk);
      i = end;
      re.lastIndex = end;
    }
    return out + row.slice(i);
  };
  const copies = Array.from({ length: k }, (_, j) => shiftRow(rowXml, after - r + j + 1)).join('');
  const at = t.rowRanges[after].end;
  const edits: SpliceEdit[] = [{ start: at, end: at, replacement: copies }];
  for (let i = after + 1; i < t.rows.length; i++) {
    for (const c of t.rows[i]) {
      if (!c.addrTagRange) continue;
      edits.push({ start: c.addrTagRange.start, end: c.addrTagRange.end, replacement: shift(xml.slice(c.addrTagRange.start, c.addrTagRange.end), k) });
    }
  }
  // 표 여는 태그의 rowCnt, 바로 뒤 크기의 높이
  const open = /<(?:\w+:)?tbl\b[^>]*>/.exec(xml.slice(t.start));
  if (open) {
    const s = t.start + open.index;
    edits.push({ start: s, end: s + open[0].length, replacement: open[0].replace(/\browCnt="(\d+)"/, (_m, n) => `rowCnt="${Number(n) + k}"`) });
    const rowH = Number(/<(?:\w+:)?cellSz\b[^>]*\bheight="(\d+)"/.exec(rowXml)?.[1] ?? 0);
    const after = s + open[0].length;
    const sz = /^<(?:\w+:)?sz\b[^>]*\/>/.exec(xml.slice(after));
    if (sz && rowH) edits.push({ start: after, end: after + sz[0].length, replacement: sz[0].replace(/\bheight="(\d+)"/, (_m, n) => `height="${Number(n) + rowH * k}"`) });
  }
  return applySplices(xml, edits);
}

function cellAt(row: ScanCell[], col: number): ScanCell | undefined {
  return row.find((c) => (c.colAddr ?? -1) === col);
}

/** 칸 글 바꾸기 (첫 문단에 쓰고 나머지 문단은 비움).
 *  글이 바뀐 문단의 줄 배치 캐시(linesegarray)는 지운다: 한글이 저장한 서식이면 옛 글 길이의 줄 하나가 남아,
 *  긴 품목 이름이 한 줄에 눌려 그려졌다(양식 채우기 clearCells 와 같은 처리) */
function setCell(xml: string, cell: ScanCell | undefined, text: string, edits: SpliceEdit[]): void {
  if (!cell?.paragraphs.length) return;
  cell.paragraphs.forEach((p, i) => {
    const want = i === 0 ? text : '';
    if (p.text === want) return;
    const s = buildParagraphSplices(p, want, xml);
    if (!s) return;
    edits.push(...s);
    const end = xml.indexOf('</hp:p>', p.start);
    const seg = /<((?:\w+:)?linesegarray)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1>)/.exec(xml.slice(p.start, end < 0 ? undefined : end));
    if (seg) edits.push({ start: p.start + seg.index, end: p.start + seg.index + seg[0].length, replacement: '' });
  });
}

/** 서식에 값 넣기. values[i][field] = 그 줄의 칸 글, totals[field] = 합계 줄 값 */
/** 서식 표의 합계 줄 자리 — 미리보기·복사 표를 저장 파일과 같은 차례로 (합계 줄이 없으면 none) */
export async function templateTotalAt(templatePath: string | Uint8Array, strict = false): Promise<'top' | 'bottom' | 'none'> {
  const at = await locate(await openTemplate(templatePath), strict);
  if (!at) return 'none';
  // 채울 줄은 저장 때와 같게(빈 줄 + 옛 자료 줄)
  const { rows, total } = fillRows(at, at.heads.map((h) => fieldOf(h.text)));
  if (total < 0) return 'none';
  return rows.length && total > rows[0] ? 'bottom' : 'top';
}

/** strict: 그때그때 고른 서식(지급조서 등) — formColumns·receiptTableLabels 와 같은 표를 골라야 한다(라벨 칸과 빈칸이 번갈아 있는 위쪽 정보 표에 영수증이 들어갔다) */
export async function fillTemplate(templatePath: string | Uint8Array, columns: Array<{ field: string }>, values: Array<Record<string, string>>, totals: Record<string, string>, strict = false): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const zip = await openTemplate(templatePath);
  const warnings: string[] = [];
  let at = await locate(zip, strict);
  if (!at) throw new Error('서식에서 영수증을 넣을 표를 찾지 못했습니다. 표 머리에 일자·거래처(지급처)·금액 같은 칸 이름이 있는 한글 서식인지 확인하세요.');
  // 서식이 바뀌어 칸 수가 달라졌으면 이름으로 다시 맞춘다
  const fields = at.heads.length === columns.length ? columns.map((c) => c.field) : at.heads.map((h) => fieldOf(h.text));
  if (at.heads.length !== columns.length) warnings.push('서식 표의 칸 수가 학습할 때와 달라 칸 이름으로 다시 맞췄습니다.');
  // 채울 줄: 빈 줄 + 지난번에 채운 자료 줄(지난달 조서를 서식으로 쓴 경우). 자료 줄은 칸 글을 모두 바꾼다
  let { rows: slots, old, total } = fillRows(at, fields);
  if (old.size) warnings.push('서식 표에 적혀 있던 예전 내용은 지우고 채웠습니다. 빈 서식을 넣으면 이 알림이 나오지 않습니다.');
  if (slots.length < values.length) {
    const need = values.length - slots.length;
    // 복제할 줄: 칸을 모두 제 것으로 가진 마지막 채울 줄 (세로로 합친 칸에 걸친 줄을 복제하면 그 열 칸이 없는 줄이 생겨 값이 빠졌다).
    // 채울 줄이 없으면(머리줄·합계만) 머리줄을 복제해 칸 글을 모두 바꾼다
    const own = (r: number) => at!.heads.every((h) => cellAt(at!.table.rows[r], h.col)) && at!.table.rows[r].every((c) => (c.rowSpan || 1) === 1);
    const src = slots.length ? ([...slots].reverse().find(own) ?? slots[slots.length - 1]) : at.header;
    // 머리줄 바로 아래 합계가 있으면 사본은 합계 밑에 (합계 줄은 머리줄 바로 아래 그대로)
    const after = !slots.length && total === at.header + 1 ? total : src;
    // 고른 줄도 합친 칸에 걸쳐 있으면(모든 빈 줄이 합친 비고 칸 안) 그 열에 빈 칸을 더해 복제한다
    const extra = src === at.header ? [] : coverCells(at.xml, at.table, src, at.heads.map((h) => h.col));
    zip.file(at.section, insertRows(at.xml, at.table, src, need, after, extra));
    at = await locate(zip, strict);
    if (!at) throw new Error('서식 표에 줄을 더하지 못했습니다.');
    if (slots.length) {
      ({ rows: slots, old, total } = fillRows(at, fields));
      // 복제한 줄은 대응표에 없는 칸 글도 비운다: 인쇄된 연번 "2" 를 그대로 복제해 연번이 1·2·2 가 됐다
      for (let i = 1; i <= need; i++) old.add(after + i);
    } else {
      total = bodyRows(at.table, at.header).total;
      slots = Array.from({ length: need }, (_, i) => after + 1 + i);
      old = new Set(slots);
    }
  }
  const edits: SpliceEdit[] = [];
  const { xml, table } = at;
  /** 위 줄과 세로로 합친 칸이라 이 줄 값을 못 넣은 칸 이름 */
  const covered = new Set<string>();
  const write = (r: number, v: Record<string, string>) => {
    if (old.has(r)) {
      // 옛 자료 줄·머리줄 사본: 대응표에 없는 칸(비고 등)의 옛 글도 비운다
      for (const c of table.rows[r]) {
        const k = at!.heads.findIndex((h) => h.col === (c.colAddr ?? -1));
        const f = k >= 0 ? fields[k] : '';
        setCell(xml, c, f ? v[f] ?? '' : '', edits);
      }
      return;
    }
    at!.heads.forEach((h, k) => {
      const f = fields[k];
      const c = cellAt(table.rows[r], h.col);
      if (f && !c && v[f]) covered.add(h.text);
      if (f) setCell(xml, c, v[f] ?? '', edits);
    });
  };
  values.forEach((v, i) => {
    if (slots[i] !== undefined) write(slots[i], v);
  });
  // 영수증보다 많은 옛 자료 줄은 비운다 (옛 금액이 남아 합계와 어긋나지 않게)
  for (const r of slots.slice(values.length)) if (old.has(r)) write(r, {});
  if (covered.size) warnings.push(`서식의 ${[...covered].join('·')} 칸이 여러 줄에 걸쳐 합쳐져 있어 둘째 줄부터는 그 칸 값을 넣지 못했습니다. 한/글에서 칸 합치기를 풀거나 값을 직접 적으세요.`);
  if (total >= 0) {
    at.heads.forEach((h, k) => {
      const f = fields[k];
      const c = cellAt(table.rows[total], h.col);
      if (f && totals[f] !== undefined && c && !isTotalCell(cellText(c))) setCell(xml, c, totals[f], edits);
    });
  }
  zip.file(at.section, applySplices(xml, edits));
  // HWPX 규칙: mimetype 은 맨 앞·압축 없음
  const mimetype = await zip.file('mimetype')?.async('uint8array');
  if (mimetype) zip.file('mimetype', mimetype, { compression: 'STORE' });
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  logger.info(`[receipt] 서식 채움 ${values.length}줄 (${typeof templatePath === 'string' ? basename(templatePath) : '고른 서식'})`);
  return { bytes, warnings };
}

/** 지출조서 만들기 — 줄들 → 클립보드용 TSV·HTML 표, 저장하면 HWPX (기본 서식 또는 등록한 기관 서식)
 *
 * 기본 서식: 제목 "지출조서", 기관·부서·작성일 한 줄, 표(연번 | 지출일자 | 거래처 | 사업자등록번호 | 적요(품목) | 금액 | 결제방법 | 비고).
 * 합계 줄은 머리줄 바로 아래(공문 표 관행). 금액은 천 단위 쉼표. 기관 서식이면 그 표의 칸 차례·이름·합계 줄 자리를 따른다
 * (미리보기·복사 표도 저장 파일과 같은 차례).
 */

import { atomicWriteFile } from '../files/io.js';
import { existsSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import type { ReceiptRow } from '../../types/rpc-contract.js';
import { getSettings } from '../../infra/config.js';
import { outputFile, safeFileName, stemOf } from '../output/index.js';
import { formatOf } from '../files/format.js';
import { sampleBytes } from '../style/extract.js';
import { fillGuarded, sameLeft } from '../fill/index.js';
import { fillTemplate, formColumns, headerKey, receiptTableLabels, templateTotalAt, thousandsHeads } from './template.js';
import { dateIn } from './parse.js';
import { neutral } from '../excel/csv.js';

const DEFAULT_COLUMNS: Array<{ header: string; field: string }> = [
  { header: '연번', field: 'seq' }, { header: '지출일자', field: 'date' }, { header: '거래처', field: 'vendor' }, { header: '사업자등록번호', field: 'brn' },
  { header: '적요(품목)', field: 'purpose' }, { header: '금액', field: 'amount' }, { header: '결제방법', field: 'payment' }, { header: '비고', field: 'note' },
];
const MONEY_FIELDS = new Set(['amount', 'supply', 'vat']);

/** 숫자만 (쉼표·원·₩ 빼고, 전각 숫자는 반각으로). 공문서의 음수 표기 △·▲·(괄호)는 빼는 금액. 못 읽으면 0 */
export const toNumber = (s: string | undefined) => {
  const t = (s ?? '').normalize('NFKC').trim();
  const d = t.replace(/[^\d-]/g, '');
  const n = Number(d);
  if (!d || !Number.isFinite(n)) return 0;
  return n > 0 && /^[△▲]|^\(.*\)$/.test(t) ? -n : n;
};
export const comma = (n: number) => n.toLocaleString('en-US');

/** 2026-10-28 · 2026.10.28 · 2026/10/28 · 2026년 10월 28일 → 2026. 10. 28. (공문 날짜 표기). 꼴이 다르면 그대로 */
export function dateText(s: string): string {
  const m = /^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*[.일]?$/.exec(s.trim());
  return m ? `${m[1]}. ${Number(m[2])}. ${Number(m[3])}.` : s.trim();
}

/** 머리 칸이 천원 단위("금액(천원)"·"금액 (단위: 천원)", 또는 윗칸이 천원 단위인 갈린 칸 units)면 1,000 으로 나눠 쓴다:
 *  원 단위를 그대로 넣어 1,000배가 됐다 */
const thousands = (header = '', units?: Set<string>) => /천\s*원/.test(header) || !!units?.has(header);
/** 금액 글: 천원 칸은 나눈 값(원 단위 끝자리를 잃지 않게 소수 셋째 자리까지) */
const money = (n: number, header = '', units?: Set<string>) => (thousands(header, units) ? (n / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 }) : comma(n));

/** 칸 글 (field → 그 줄 값) */
function cellOf(row: ReceiptRow, field: string, i: number, header = '', units?: Set<string>): string {
  if (field === 'seq') return String(i + 1);
  if (field === 'date') return dateText(row.date);
  const v = (row as unknown as Record<string, string | undefined>)[field] ?? '';
  if (MONEY_FIELDS.has(field)) return v.trim() ? money(toNumber(v), header, units) : '';
  return v.replace(/\s+/g, ' ').trim();
}

function warnThousands(columns: Array<{ header?: string; field: string }>, warnings: string[], units?: Set<string>): void {
  const hit = columns.filter((c) => MONEY_FIELDS.has(c.field) && thousands(c.header, units)).map((c) => c.header);
  if (hit.length) warnings.push(`${hit.join('·')} 칸은 천원 단위라 금액을 1,000으로 나눠 넣었습니다(원 단위 끝자리는 소수로). 서식의 반올림 규칙에 맞게 고치세요.`);
}

export interface ReportTable {
  headers: string[];
  fields: string[];
  /** 합계 줄 (첫 칸 "합계") */
  total: string[];
  rows: string[][];
  /** 합계 줄 자리: 머리줄 바로 아래(기본)·줄들 아래·없음 (기관 서식을 따름) */
  totalAt: 'top' | 'bottom' | 'none';
}

/** template: 기관 서식. 서식의 합계 줄에는 금액만 들어가므로 "영수증 N장" 은 넣지 않는다 */
export function buildTable(rows: ReceiptRow[], columns = DEFAULT_COLUMNS, totalAt: ReportTable['totalAt'] = 'top', template = false, units?: Set<string>): ReportTable {
  const fields = columns.map((c) => c.field);
  const body = rows.map((r, i) => columns.map((c) => cellOf(r, c.field, i, c.header, units)));
  const sums = Object.fromEntries([...MONEY_FIELDS].map((f) => [f, rows.reduce((s, r) => s + toNumber((r as unknown as Record<string, string>)[f]), 0)]));
  const total = fields.map((f, k) => {
    if (MONEY_FIELDS.has(f)) return f === 'amount' || sums[f] ? money(sums[f], columns[k].header, units) : '';
    if (f === 'purpose' && !template) return `영수증 ${rows.length}장`;
    return k === 0 ? '합계' : '';
  });
  if (total[0] !== '합계' && !MONEY_FIELDS.has(fields[0])) total[0] = '합계';
  return { headers: columns.map((c) => c.header || ''), fields, total, rows: body, totalAt };
}

/** 머리줄 다음 줄들 (합계 줄 자리대로) */
const ordered = <T>(t: ReportTable, total: T, rows: T[]): T[] => (t.totalAt === 'top' ? [total, ...rows] : t.totalAt === 'bottom' ? [...rows, total] : rows);

// 영수증에서 읽은 값이 = + - @ 로 시작하면 엑셀에 붙일 때 수식이 된다(=HYPERLINK 등) → 앞에 ' (금액·음수는 그대로)
const tsvCell = (s: string) => neutral(s.replace(/[\t\r\n]+/g, ' '));
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 엑셀·한글 붙여 넣기: 머리줄 · 합계 · 줄들 (합계 자리는 totalAt) */
export function toTsv(t: ReportTable): string {
  return [t.headers, ...ordered(t, t.total, t.rows)].map((r) => r.map(tsvCell).join('\t')).join('\r\n');
}

/** 한글·워드·메일에 붙여 넣는 HTML 표 (테두리·금액 오른쪽 맞춤·합계 굵게) */
export function toHtml(t: ReportTable): string {
  const td = (s: string, f: string, tag = 'td', extra = '') =>
    `<${tag} style="border:1px solid #000;padding:2px 6px;${MONEY_FIELDS.has(f) ? 'text-align:right;' : f === 'seq' || f === 'date' || f === 'payment' ? 'text-align:center;' : ''}${extra}">${esc(s)}</${tag}>`;
  const head = `<tr>${t.headers.map((h) => `<th style="border:1px solid #000;padding:2px 6px;background:#f2f2f2;text-align:center;">${esc(h)}</th>`).join('')}</tr>`;
  const total = `<tr>${t.total.map((s, k) => td(s, t.fields[k], 'td', 'font-weight:bold;')).join('')}</tr>`;
  const rows = t.rows.map((r) => `<tr>${r.map((s, k) => td(s, t.fields[k])).join('')}</tr>`);
  return `<table style="border-collapse:collapse;font-size:10pt;">${head}${ordered(t, total, rows).join('')}</table>`;
}

// 칸 글의 마크다운 표지(별표·밑줄·괄호·꺾쇠 …)는 글자로: 안 막으면 "__가온__"이 굵은 "가온"이 되고 "[링크](http://x)"가 하이퍼링크가 됐다
const mdCell = (s: string) => s.replace(/([\\`*_~[\]<>#|])/g, '\\$1').replace(/\n/g, ' ') || ' ';

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
}

async function defaultHwpx(t: ReportTable, title: string): Promise<Uint8Array> {
  const { org } = getSettings();
  const who = [org.name, org.dept].filter(Boolean).join(' ');
  const md = [
    `# ${title}`,
    '',
    `${who ? `${who} · ` : ''}작성일 ${today()}`,
    '',
    `| ${t.headers.map(mdCell).join(' | ')} |`,
    `| ${t.headers.map(() => '---').join(' | ')} |`,
    `| ${t.total.map(mdCell).join(' | ')} |`,
    ...t.rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`),
    '',
  ].join('\n');
  // 보고서 갈래 표(머리 음영·가운데 맞춤)로, A4 세로에 여덟 칸이 들어간다 (가로 용지는 표가 본문 폭을 채우지 않아 세로로)
  return new Uint8Array(await markdownToHwpx(md, { gongmun: { preset: 'report', cover: false, toc: false, totalRow: 'top' } }));
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

/** 그때그때 고른 서식(공문에 붙일 지급조서·지출조서 등). 미리보기가 고칠 때마다 부르므로 같은 파일이면 다시 읽지 않는다 */
interface Form { key: string; name: string; bytes: Uint8Array; columns: Array<{ header: string; field: string }> | null; totalAt: ReportTable['totalAt'] }
let formCache: Form | null = null;
async function loadForm(path: string, signal: AbortSignal): Promise<Form> {
  const fmt = formatOf(path);
  if (fmt !== 'hwp' && fmt !== 'hwpx') throw new Error('서식은 한글 문서(HWP·HWPX)만 됩니다. 공문에 붙일 지급조서·지출조서 한글 파일을 고르세요.');
  const st = statSync(path);
  const key = `${path}|${st.size}|${st.mtimeMs}`;
  if (formCache?.key === key) return formCache;
  // HWP 는 서식 그대로 HWPX 로 (원본은 건드리지 않는다)
  const bytes = await sampleBytes(path, signal);
  const columns = await formColumns(bytes);
  const totalAt = columns ? await templateTotalAt(bytes, true).catch(() => 'top' as const) : 'none';
  formCache = { key, name: basename(path), bytes, columns, totalAt };
  return formCache;
}

/** 표 밖 칸(라벨 옆 칸·「라벨: 값」)에 넣을 값. 영수증 표의 머리 칸과 같은 이름은 뺀다(그 머리 아래 첫 줄 칸을 덮는다).
 *  noTable: 영수증 표가 없는 서식이면 영수증 한 장의 값(지급처·금액 등)도 칸에 */
function outsideValues(rows: ReceiptRow[], heads: string[], noTable: boolean): Record<string, string> {
  const { org } = getSettings();
  const total = comma(rows.reduce((sum, r) => sum + toNumber(r.amount), 0));
  // 날짜는 화면에서 사람이 고쳐 꼴이 섞일 수 있다(2026-11-4) → YYYY-MM-DD 로 맞춰 차례를 정한다 (글자 차례면 11-10 이 11-4 보다 앞이었다)
  const dates = rows.map((r) => r.date.trim()).filter(Boolean).map((d) => ({ d, key: dateIn(d) ?? d })).sort((a, b) => a.key.localeCompare(b.key)).map((x) => x.key);
  const first = dates[0];
  const last = dates[dates.length - 1];
  const period = !first ? '' : first === last ? dateText(first) : `${dateText(first)} ~ ${dateText(last)}`;
  const v: Record<string, string> = {};
  const put = (names: string[], value: string | undefined) => { if (value?.trim()) for (const n of names) v[n] = value.trim(); };
  put(['지급총액', '총지급액', '지출총액', '총지출액', '합계금액', '총액', '총금액', '금액합계'], total);
  put(['건수', '총건수', '매수', '영수증매수', '증빙매수'], String(rows.length));
  put(['기간', '지급기간', '지출기간', '사용기간', '집행기간'], period);
  put(['작성일', '작성일자', '작성연월일', '신청일', '신청일자', '청구일', '청구일자'], today());
  put(['부서', '부서명', '소속', '소속부서'], org.dept);
  put(['기관명'], org.name);
  put(['작성자'], org.person);
  if (noTable && rows.length === 1) {
    const r = rows[0];
    put(['지급처', '거래처', '상호', '업체명'], r.vendor);
    put(['지급일', '지급일자', '지출일', '지출일자', '사용일자'], r.date && dateText(r.date));
    put(['내역', '적요', '용도', '품명'], r.purpose);
    put(['사업자등록번호'], r.brn);
    put(['금액', '지급액', '지급금액', '지출금액'], r.amount && comma(toNumber(r.amount)));
  }
  const taken = new Set(heads.map(headerKey));
  return Object.fromEntries(Object.entries(v).filter(([k]) => !taken.has(headerKey(k))));
}

/** kordoc 양식 채우기가 칸 이름을 견주는 꼴 (fillHwpx 의 막을 칸 이름도 이 꼴로 받는다) */
const labelKey = (s: string) => s.trim().replace(/[:：\s()（）·]/g, '');
/** 결재란·서명란 직위: 칸 이름 앞부분만 같아도 맞추는 채우기가 "부서" 를 "부서장" 칸에 넣었다 */
const SIGN_TITLES = ['담당', '담당자', '주무관', '주임', '계장', '팀장', '과장', '부서장', '국장', '실장', '소장', '부장', '차장', '원장', '센터장', '단장', '본부장', '처장', '청장', '기관장', '결재', '협조', '검토', '확인', '승인', '기안자', '검토자', '결재자', '확인자'];

/** 표 밖 칸 채우기 (양식 채우기와 같은 칸 찾기: 같은 이름 칸이 여러 곳이면 넣지 않는다). 영수증 표 안의 칸(합계 줄 "총액" 옆 등)과
 *  결재란 직위 칸은 막는다(blocked). 채운 칸 이름 */
async function fillOutside(bytes: Uint8Array, values: Record<string, string>, tableLabels: string[], warnings?: string[], signal?: AbortSignal): Promise<{ bytes: Uint8Array; filled: string[] }> {
  if (!Object.keys(values).length) return { bytes, filled: [] };
  const mine = new Set([...SIGN_TITLES, ...tableLabels].map(labelKey).filter(Boolean));
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  // 큰 표가 든 서식은 작업자에서 채운다(엔진 스레드에서 바로 불러 5천 행 표 서식에 호출마다 2초씩 멈췄다)
  const fill = (v: Record<string, string>) => fillGuarded(buf, v, mine, signal);
  let r = await fill(values);
  // 들어간 칸 이름이 천원 단위("지급총액(천원)")면 그 금액을 1,000 으로 나눠 다시 채운다: 표는 96.8 인데 표 밖 칸은 96,800 이었다
  const unitKeys = new Set<string>();
  const unitLabels = new Set<string>();
  for (const x of r.filled) {
    if (!/천\s*원/.test(x.label)) continue;
    for (const [k, v] of Object.entries(values)) if (v === x.value && /^-?[\d,]+$/.test(v)) { unitKeys.add(k); unitLabels.add(x.label.replace(/\s+/g, ' ').trim()); }
  }
  if (unitKeys.size) {
    r = await fill({ ...values, ...Object.fromEntries([...unitKeys].map((k) => [k, money(toNumber(values[k]), '천원')])) });
    warnings?.push(`${[...unitLabels].join('·')} 칸은 천원 단위라 금액을 1,000으로 나눠 넣었습니다. 서식의 반올림 규칙에 맞게 고치세요.`);
  }
  const again = sameLeft(r, Object.keys(values));
  if (again.length) warnings?.push(`같은 이름의 빈칸이 더 있어 앞 칸에만 넣었습니다: ${again.join('·')}. 나머지 칸은 문서를 열어 직접 채우세요.`);
  if (r.rejected.length) warnings?.push(`같은 이름 칸이 여러 곳이라 넣지 않았습니다: ${r.rejected.join('·')}. 그 칸은 문서를 열어 직접 채우세요.`);
  return { bytes: new Uint8Array(r.buffer), filled: [...new Set(r.filled.map((x) => x.label.replace(/\s+/g, ' ').trim()).filter(Boolean))] };
}

/** 이름을 잡아 둔 결과 파일에 쓴다. 쓰다 실패하면 잡아 둔 빈 파일을 지운다(디스크가 차면 "지출조서_날짜.hwpx" 0바이트가 남았다) */
async function writeClaimed(path: string, bytes: Uint8Array): Promise<void> {
  try {
    await atomicWriteFile(path, bytes);
  } catch (err) {
    await rm(path, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function receiptReport(p: { rows: ReceiptRow[]; save?: boolean; template?: boolean; form_path?: string; output_path?: string; output_dir?: string; title?: string }, signal: AbortSignal): Promise<{
  output_path?: string; tsv: string; html: string; total: number; count: number; template?: string; warnings: string[];
}> {
  const warnings: string[] = [];
  // 공급가액 + 부가세가 금액과 맞지 않으면(금액만 고침) 그 둘은 옛 값이다: 그대로 넣으면 서식의 합이 어긋났다 → 비우고 알린다
  const num = (v?: string) => Number(String(v ?? '').replace(/[^\d-]/g, '')) || 0;
  const seen = new Map<string, number>();
  const duplicates = new Set<number>();
  const missing: number[] = [];
  p.rows.forEach((r, i) => {
    if (!r.purpose?.trim()) missing.push(i + 1);
    const vendor = r.brn?.trim() || r.vendor?.trim();
    if (!vendor || !r.date?.trim() || !toNumber(r.amount)) return;
    const key = JSON.stringify([r.date.trim(), vendor, toNumber(r.amount), r.payment?.trim(), r.approval?.trim()]);
    const first = seen.get(key);
    if (first === undefined) seen.set(key, i + 1);
    else duplicates.add(first).add(i + 1);
  });
  if (duplicates.size) warnings.push(`${[...duplicates].join('·')}번은 날짜·거래처·금액이 같은 전표입니다. 중복 제출인지 확인하세요. 합계에는 모두 포함했습니다.`);
  if (missing.length) warnings.push(`${missing.join('·')}번 영수증의 적요가 비었습니다. 지출 목적을 확인하세요.`);
  const mismatched: number[] = [];
  p = { ...p, rows: p.rows.map((r, i) => {
    if (!String(r.supply ?? '').trim() || !String(r.vat ?? '').trim() || num(r.supply) + num(r.vat) === num(r.amount)) return r;
    mismatched.push(i + 1);
    return { ...r, supply: '', vat: '' };
  }) };
  if (mismatched.length) warnings.push(`${mismatched.join('·')}번 영수증은 공급가액과 부가세의 합이 금액과 달라 두 칸을 비웠습니다. 영수증을 보고 채우세요.`);
  if (p.form_path?.trim()) {
    if (existsSync(p.form_path)) return formReport(p, await loadForm(p.form_path, signal), warnings, signal);
    warnings.push(`고른 서식(${basename(p.form_path)})을 찾지 못해 ${getSettings().receipt?.template_path ? '등록한 기관 서식' : '기본 서식'}으로 만들었습니다. 서식을 다시 고르세요.`);
  }
  const s = getSettings().receipt;
  const useTemplate = p.template !== false && !!s?.template_path;
  if (useTemplate && !existsSync(s.template_path)) warnings.push('등록한 지출조서 서식 사본이 없어 기본 서식으로 만들었습니다. 설정 › 내 기관 정보에서 서식을 다시 넣으세요.');
  const tpl = useTemplate && existsSync(s.template_path) ? s : null;
  const columns = tpl ? tpl.columns.filter((c) => c.field).map((c) => ({ header: c.header, field: c.field })) : DEFAULT_COLUMNS;
  if (tpl && !columns.length) warnings.push('서식의 칸 대응표가 비어 있습니다. 설정 › 내 기관 정보의 지출조서 서식에서 칸을 고르세요.');
  const fromTpl = !!tpl && columns.length > 0;
  const totalAt = tpl && fromTpl ? await templateTotalAt(tpl.template_path).catch(() => 'top' as const) : 'top';
  const units = fromTpl ? await thousandsHeads(tpl!.template_path).catch(() => new Set<string>()) : undefined;
  const table = buildTable(p.rows, fromTpl ? columns : DEFAULT_COLUMNS, totalAt, fromTpl, units);
  if (fromTpl) warnThousands(columns, warnings, units);
  const total = p.rows.reduce((sum, r) => sum + toNumber(r.amount), 0);
  const out = { tsv: toTsv(table), html: toHtml(table), total, count: p.rows.length, ...(tpl ? { template: tpl.template_name } : {}), warnings };
  if (p.save === false) return out;
  signal.throwIfAborted();
  let bytes: Uint8Array;
  if (tpl) {
    const values = p.rows.map((r, i) => Object.fromEntries(tpl.columns.filter((c) => c.field).map((c) => [c.field, cellOf(r, c.field, i, c.header, units)])));
    const totals = Object.fromEntries(table.fields.map((f, k) => [f, table.total[k]]).filter(([f]) => MONEY_FIELDS.has(f)));
    const r = await fillTemplate(tpl.template_path, tpl.columns, values, totals);
    warnings.push(...r.warnings);
    // 표 밖 칸(작성일·부서·지급총액 등)도
    const o = await fillOutside(r.bytes, outsideValues(p.rows, tpl.columns.map((c) => c.header), false), await receiptTableLabels(r.bytes), warnings, signal);
    bytes = o.bytes;
    if (o.filled.length) warnings.push(`표 밖 칸도 채웠습니다: ${o.filled.join('·')}. 맞는지 확인하세요.`);
  } else {
    bytes = await defaultHwpx(table, p.title?.trim() || '지출조서');
  }
  const output_path = outputFile({ output_path: p.output_path, output_dir: p.output_dir, name: `지출조서_${stamp()}.hwpx`, claim: true });
  await writeClaimed(output_path, bytes);
  return { ...out, output_path };
}

/** 고른 서식에 채우기: 영수증 표가 있으면 영수증마다 한 줄, 표 밖 칸(지급총액·건수·기간·작성일·부서)도. 표가 없으면 표 밖 칸만 */
async function formReport(p: Parameters<typeof receiptReport>[0], form: Form, warnings: string[], signal: AbortSignal): Promise<Awaited<ReturnType<typeof receiptReport>>> {
  const columns = form.columns?.filter((c) => c.field) ?? [];
  const units = columns.length ? await thousandsHeads(form.bytes, true).catch(() => new Set<string>()) : undefined;
  const table = buildTable(p.rows, columns.length ? columns : DEFAULT_COLUMNS, columns.length ? form.totalAt : 'top', columns.length > 0, units);
  warnThousands(columns, warnings, units);
  const total = p.rows.reduce((sum, r) => sum + toNumber(r.amount), 0);
  const out = { tsv: toTsv(table), html: toHtml(table), total, count: p.rows.length, template: form.name, warnings };
  if (p.save === false) return out;
  signal.throwIfAborted();
  let bytes = form.bytes;
  if (columns.length) {
    const values = p.rows.map((r, i) => Object.fromEntries(columns.map((c) => [c.field, cellOf(r, c.field, i, c.header, units)])));
    const totals = Object.fromEntries(table.fields.map((f, k) => [f, table.total[k]]).filter(([f]) => MONEY_FIELDS.has(f)));
    const r = await fillTemplate(form.bytes, form.columns!, values, totals, true);
    bytes = r.bytes;
    warnings.push(...r.warnings);
  } else if (!form.columns && p.rows.length > 1) {
    warnings.push(`서식에 영수증을 한 줄씩 넣을 표가 없어 표 밖 칸(합계·건수·기간 등)만 채웠습니다. 영수증 ${p.rows.length}장의 내역은 [표 복사]로 붙여 넣으세요.`);
  }
  const o = await fillOutside(bytes, outsideValues(p.rows, form.columns?.map((c) => c.header) ?? [], !form.columns), form.columns ? await receiptTableLabels(bytes, true) : [], warnings, signal);
  if (o.filled.length) warnings.push(`표 밖 칸도 채웠습니다: ${o.filled.join('·')}. 맞는지 확인하세요.`);
  else if (!columns.length) warnings.push('서식에서 채울 칸을 찾지 못했습니다. 칸 이름(지급처·금액·작성일 등) 옆에 빈칸이 있는 서식인지 확인하세요.');
  const output_path = outputFile({ output_path: p.output_path, output_dir: p.output_dir, name: `${safeFileName(stemOf(form.name))}_작성.hwpx`, claim: true });
  await writeClaimed(output_path, o.bytes);
  return { ...out, output_path };
}

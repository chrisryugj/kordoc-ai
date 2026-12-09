/** 문서 수합 (collect_gather·collect_roster) — 부서 제출물 폴더 + 부서 명단 → 엑셀 한 장 + 미제출 부서·독촉 글
 *
 * 1. 엑셀·CSV 제출물: 열 이름 줄(칸이 둘 이상 찬 첫 줄) 아래를 행으로 잇는다. 합계·소계 줄은 뺀다(수합 합계와 겹친다).
 * 2. 한글·워드·PDF: 누름틀·라벨 표 칸(extract/readFormDoc). 문서 절반 이상에 있는 칸을 기준 칸으로 삼고,
 *    기준 칸의 60% 이상을 가진 문서를 같은 서식으로 친다.
 * 3. 서식이 다른 문서는 use_ai 이고 AI 가 연결돼 있으면 기준 칸으로 AI 가 뽑고, 아니면 "따로 봐야 할 문서"로 남긴다.
 * 열 이름은 띄어쓰기·괄호 설명을 지우고 맞춘다(희망 인원(명) = 희망인원). 부서·담당자·연락처는 흔한 다른 이름도 같은 열로 친다.
 */

import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import JSZip from 'jszip';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { BatchItemResult, CollectGatherParams, CollectGatherResult } from '../../types/rpc-contract.js';
import { sendProgress } from '../../infra/progress.js';
import { aiStatus } from '../ai/status.js';
import { extractTable } from '../ai/extract.js';
import { parseDoc, readTextFile } from '../converter/index.js';
import { errorText } from '../errors.js';
import { parseCsv } from '../excel/csv.js';
import { headerNames, tableGrid, tableMerges } from '../excel/index.js';
import { buildXlsx } from '../excel/xlsx.js';
import { readFormDoc } from '../extract/index.js';
import { writeWithBackup } from '../files/backup.js';
import { formatOf } from '../files/format.js';
import { atomicWriteFile } from '../files/io.js';
import { entryText } from '../files/zip-read.js';
import { outputFile, safeFileName, stemOf } from '../output/index.js';
import { buildBook, buildStatus, reminderText, type Column, type GatherRow } from './book.js';
import { matchDept, norm, rosterFromFile, rosterFromText } from './dept.js';
import { splitName } from '../versions/index.js';

const EXCEL = new Set(['xlsx', 'xls', 'csv']);
const DEPT_KEY = '부서명';
const SYNONYM: Array<[RegExp, string]> = [
  [/^(부서|부서명|소속|소속부서|과명|팀명|제출부서|부서및팀)$/, DEPT_KEY],
  [/^(담당|담당자|담당자명|작성자)$/, '담당자'],
  [/^(연락처|전화|전화번호|내선|내선번호)$/, '연락처'],
];
/** 표 머리 줄을 칸으로 잘못 읽은 것 (항목 | 내용) */
const HEADER_VALUE = /^(내용|내역|값|기재란|작성란|기재내용)$/;
const TOTAL_CELL = /^(합계|총계|소계|계|총합계)$/;

/** 열 맞추기 열쇠 */
export function colKey(label: string): string {
  const k = norm(label.replace(/\(.*?\)|（.*?）/g, ''));
  return SYNONYM.find(([re]) => re.test(k))?.[1] ?? k;
}

/** 한 파일 안의 열 열쇠와 이름. 비슷한 이름 묶기(부서 = 팀명)는 파일 사이에서만 한다:
 *  한 파일에 "부서 | 팀명"·"전화번호 | 내선번호"가 함께 있으면 뒤 열은 제 이름으로 따로 둔다 (묶으면 뒤 열 값이 말없이 사라진다).
 *  splitSame 이면 완전히 같은 이름도 가른다("금액 | 금액" → 금액, 금액 (2). 엑셀의 열은 저마다 다른 값이다) */
export function fileKeys(labels: string[], splitSame: boolean): Array<{ key: string; label: string } | null> {
  const used = new Set<string>();
  return labels.map((label) => {
    const key = colKey(label);
    if (!used.has(key)) { used.add(key); return { key, label }; }
    const own = norm(label.replace(/\(.*?\)|（.*?）/g, ''));
    if (!used.has(own)) { used.add(own); return { key: own, label }; }
    if (!splitSame) return null;
    for (let n = 2; ; n++) {
      const numbered = `${own} (${n})`;
      if (!used.has(numbered)) { used.add(numbered); return { key: numbered, label: `${label} (${n})` }; }
    }
  });
}

interface DocSub { kind: 'doc'; path: string; fields: Array<{ label: string; value: string }>; text: string; title: string }
interface ExcelSub { kind: 'excel'; path: string; header: string[]; rows: string[][]; text?: string }

/** 한글 제출물 속 명단형 표(머리 줄 + 자료 줄 둘 이상, 첫 칸이 연번·번호): 엑셀 제출물처럼 줄마다 한 행으로 읽는다.
 *  "이름: 값" 서식으로 읽으면 첫 줄만, 그것도 머리 칸끼리 짝을 지어("연번 → 성명") 엉뚱한 열·값이 나왔다 */
function listTable(tables: Awaited<ReturnType<typeof readFormDoc>>['tables']): { header: string[]; rows: string[][] } | null {
  let best: { header: string[]; rows: string[][] } | null = null;
  for (const t of tables) {
    const grid = tableGrid(t);
    if (grid.length < 2 || grid[0].length < 3 || grid[0].some((c) => !c.trim())) continue;
    const data = grid.slice(1).filter((r) => r.some((c) => c.trim()));
    // 첫 머리 칸이 연번·번호면 자료가 한 줄이어도 명단(한 명만 낸 부서), 아니면 첫 칸이 번호인 자료 줄이 둘 이상일 때만
    const headed = /^(연번|번호|순번|no\.?)$/i.test(norm(grid[0][0]));
    const numbered = data.length >= 2 && data.every((r) => /^\d{1,4}\.?$/.test((r[0] ?? '').trim()));
    if (!data.length || !(headed || numbered)) continue;
    let read: { header: string[]; rows: string[][] };
    try { read = sheetRows(grid, tableMerges(t) ?? []); } catch { continue; }
    if (!best || read.rows.length > best.rows.length) best = read;
  }
  return best;
}

/** 마크다운 첫 제목 (없으면 표가 아닌 첫 줄) */
function docTitle(md: string): string {
  const lines = md.split('\n').map((l) => l.trim()).filter(Boolean);
  const h = lines.find((l) => /^#{1,3}\s/.test(l));
  const t = (h ?? lines.find((l) => !l.startsWith('|') && !l.startsWith('!')) ?? '').replace(/^#+\s*/, '').replace(/[*_\\]/g, '').trim();
  return t.length <= 60 ? t : '';
}

/** 작성 예시·작성 요령 시트 (기관 서식에 흔하다: 예시 값이 합계에 들어갔다) */
export const GUIDE_SHEET = /예시|작성\s*(?:요령|방법|안내)|기재\s*요령|sample|example/i;

/** 칸 격자 → 머리(열 이름)·자료 줄 */
function sheetRows(grid: string[][], merges: NonNullable<ReturnType<typeof tableMerges>>): { header: string[]; rows: string[][] } {
  const filled = (r: string[]) => r.filter((c) => c.trim()).length;
  // "부서명: 총무과 | 작성자: 홍길동" 처럼 "이름: 값" 칸으로만 된 위쪽 정보 줄은 머리 줄이 아니다: 그 줄을 열 이름으로 읽어 부서마다 열이
  // 갈리고("부서명: 총무과"·"부서명: 기획예산과") 진짜 머리 줄은 자료 줄로 들어갔다
  const info = (r: string[]) => r.filter((c) => c.trim()).every((c) => /^[^:：]{1,15}[:：]\s*\S/.test(c.trim()));
  const hi = grid.findIndex((r) => filled(r) >= 2 && !info(r));
  if (hi < 0) throw new Error('엑셀에 열 이름 줄이 없습니다. 첫 줄에 열 이름을 적어 주세요.');
  // 머리가 두 줄이면(희망인원 > 남·여) 아랫줄을 열 이름으로: 한 줄로만 보면 "남 | 여" 줄이 부서마다 자료 줄로 들어갔다
  const head = headerNames(grid, merges, hi);
  if (!head) throw new Error('엑셀 머리 줄이 세 줄 이상으로 합쳐져 있어 어느 열이 무엇인지 정하지 못했습니다. 머리 칸 합치기를 풀고 첫 줄에 열 이름을 한 줄로 적어 주세요.');
  const header = head.names.map((c, i) => c || `열${i + 1}`);
  const rows = grid.slice(hi + head.depth).filter((r) => filled(r) > 0 && !r.some((c) => TOTAL_CELL.test(norm(c))));
  return { header, rows };
}

async function readExcel(path: string, signal: AbortSignal): Promise<{ header: string[]; rows: string[][] }> {
  if (formatOf(path) === 'csv') return sheetRows(parseCsv(await readTextFile(path)), []);
  const r = await parseDoc(path, { images: false, ocr: 'off', signal });
  // 시트마다(쪽 번호) 이름과 첫 표 — 첫 시트만 읽으면 팀별로 나눠 낸 둘째 시트가 말없이 빠졌다
  const sheets: Array<{ name: string; t: NonNullable<(typeof r.blocks)[number]['table']> }> = [];
  let name = '';
  for (const b of r.blocks) {
    if (b.type === 'heading') name = (b.text ?? '').trim();
    else if (b.type === 'table' && b.table && b.table.rows >= 2 && !sheets.some((x) => x.t === b.table)) {
      const page = b.pageNumber ?? sheets.length + 1;
      if (!sheets.some((x, i) => (r.blocks.find((q) => q.table === x.t)?.pageNumber ?? i + 1) === page)) sheets.push({ name, t: b.table });
    }
  }
  if (!sheets.length) throw new Error('엑셀 시트에서 표를 찾지 못했습니다. 첫 줄에 열 이름이 있는지 확인하세요.');
  // 작성 예시·요령 시트는 건너뛴다 (그런 시트뿐이면 첫 시트를 쓴다)
  const use = sheets.filter((x) => !GUIDE_SHEET.test(x.name));
  const picked = use.length ? use : sheets.slice(0, 1);
  const first = sheetRows(tableGrid(picked[0].t), tableMerges(picked[0].t) ?? []);
  // 머리 줄이 같은 시트는 이어 붙인다 (머리가 다른 시트는 다른 자료라 섞지 않는다)
  const key = (h: string[]) => h.map((c) => norm(c)).join('\u0000');
  for (const x of picked.slice(1)) {
    let more: { header: string[]; rows: string[][] };
    try { more = sheetRows(tableGrid(x.t), tableMerges(x.t) ?? []); } catch { continue; }
    if (key(more.header) === key(first.header)) first.rows.push(...more.rows);
  }
  return first;
}

export async function collectRoster(p: { text?: string; path?: string }, signal?: AbortSignal): Promise<{ names: string[] }> {
  const names = p.path ? await rosterFromFile(p.path, signal) : rosterFromText(p.text ?? '');
  if (!names.length) throw new Error(p.path ? '명단 파일에서 부서 이름을 찾지 못했습니다. 첫 열이나 "부서" 열에 부서 이름을 한 줄에 하나씩 적어 주세요.' : '부서 이름을 한 줄에 하나씩 적어 주세요.');
  return { names };
}

const mostCommon = (xs: string[]) => {
  const n = new Map<string, number>();
  for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
};

/** 앞서 만든 수합 엑셀 (제출물 폴더 옆에 저장돼 폴더째 다시 넣으면 섞여 들어온다) */
const OWN_OUTPUT = /_수합(?: \(\d+\))?\.xlsx$/;

/** 앞서 앱이 만든 수합 결과인가 — 이름만 보면 부서가 팀별 자료를 모아 "…_총무과_수합.xlsx" 로 낸 제출물까지 말없이 빠졌다.
 *  앱이 쓴 수합 엑셀은 '수합'·'제출 현황' 두 시트다(book.ts) */
async function isOwnOutput(path: string): Promise<boolean> {
  if (!OWN_OUTPUT.test(basename(path).normalize('NFC'))) return false;
  try {
    const zip = await JSZip.loadAsync(await readFile(path));
    const wb = (await entryText(zip, 'xl/workbook.xml')) ?? '';
    const names = [...wb.matchAll(/<(?:\w+:)?sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => m[1]);
    return names.length === 2 && names[0] === '수합' && names[1] === '제출 현황';
  } catch {
    return false;
  }
}

export async function collectGather(p: CollectGatherParams, signal: AbortSignal): Promise<CollectGatherResult> {
  const own = new Set<string>();
  for (const x of p.paths) if (await isOwnOutput(x)) own.add(x);
  p = { ...p, paths: p.paths.filter((x) => !own.has(x)) };
  if (!p.paths.length) throw new Error(own.size ? '넣은 파일이 모두 앞서 만든 수합 결과입니다. 부서가 낸 제출 파일을 넣으세요.' : '수합할 제출 파일을 넣으세요.');
  const roster = rosterFromText((p.roster ?? []).join('\n'));
  const total = p.paths.length + 1;

  // ── 읽기 ──
  const subs: Array<DocSub | ExcelSub> = [];
  const failed: BatchItemResult[] = [];
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    sendProgress({ current: i, total, message: `${basename(path)} 읽는 중 (${i + 1}/${p.paths.length})` });
    try {
      if (EXCEL.has(formatOf(path))) subs.push({ kind: 'excel', path, ...(await readExcel(path, signal)) });
      else {
        const d = await readFormDoc(path, signal);
        const list = listTable(d.tables);
        if (list) subs.push({ kind: 'excel', path, ...list, text: d.markdown });
        else subs.push({ kind: 'doc', path, fields: d.fields.filter((f) => !HEADER_VALUE.test(norm(f.value))), text: d.markdown, title: docTitle(d.markdown) });
      }
    } catch (err) {
      if (signal.aborted) throw err;
      failed.push({ path, ok: false, error: errorText(err) });
    }
  }
  const docs = subs.filter((s): s is DocSub => s.kind === 'doc');
  const excels = subs.filter((s): s is ExcelSub => s.kind === 'excel');

  // ── 기준 칸 (같은 서식) ──
  const count = new Map<string, number>();
  const labelOf = new Map<string, string>();
  const order: string[] = [];
  /** 문서의 칸 열쇠 (같은 이름이 또 나오는 칸은 null: 되풀이되는 줄의 칸이라 첫 값만 쓴다) */
  const docKeys = (d: DocSub) => fileKeys(d.fields.map((f) => f.label), false);
  for (const d of docs) {
    for (const k of docKeys(d)) {
      if (!k?.key) continue;
      count.set(k.key, (count.get(k.key) ?? 0) + 1);
      if (!labelOf.has(k.key)) { labelOf.set(k.key, k.label); order.push(k.key); }
    }
  }
  let base: string[];
  if (p.fields?.length) {
    base = [...new Set(p.fields.map(colKey).filter(Boolean))];
    p.fields.forEach((f) => labelOf.set(colKey(f), f));
  } else {
    const top = Math.max(0, ...count.values());
    const need = docs.length === 1 ? 1 : Math.max(2, Math.ceil(top / 2));
    base = order.filter((k) => (count.get(k) ?? 0) >= need);
    if (base.length < 2) base = [];
  }
  const minHit = Math.min(base.length, Math.max(2, Math.ceil(base.length * 0.6)));
  const hits = (d: DocSub) => new Set(docKeys(d).map((k) => k?.key ?? '').filter((k) => base.includes(k))).size;
  const same = base.length ? docs.filter((d) => hits(d) >= minHit) : [];
  const diff = docs.filter((d) => !same.includes(d));

  // ── 열 ──
  const columns: Column[] = base.map((k) => ({ key: k, label: labelOf.get(k) ?? k, required: true }));
  const colOf = new Map(columns.map((c) => [c.key, c]));
  const excelCount = new Map<string, number>();
  const excelKeys = new Map(excels.map((x) => [x, fileKeys(x.header, true).map((k) => k!)]));
  for (const x of excels) {
    for (const { key, label } of excelKeys.get(x)!) {
      if (!colOf.has(key)) {
        const c: Column = { key, label, required: false };
        columns.push(c);
        colOf.set(key, c);
      }
      excelCount.set(key, (excelCount.get(key) ?? 0) + 1);
    }
  }
  if (!base.length) for (const c of columns) c.required = (excelCount.get(c.key) ?? 0) >= Math.ceil(excels.length / 2);

  // ── 행 ──
  const rows: GatherRow[] = [];
  const filed: Array<{ file: string; path: string; dept: string; in_roster: boolean; failed?: boolean }> = [];
  const separate: CollectGatherResult['separate'] = [];
  const docDept = (d: DocSub) => matchDept(roster, { path: d.path, values: d.fields.filter((f) => colKey(f.label) === DEPT_KEY).map((f) => f.value), text: d.text });
  /** 문서 한 건 = 한 줄인 행 → 그 문서 경로 (같은 부서가 다시 낸 판 가리기) */
  const docRows = new Map<GatherRow, string>();
  const pushDoc = (d: DocSub, cells: Map<string, string>, note?: string, skip = false) => {
    const m = docDept(d);
    const row: GatherRow = { file: basename(d.path), dept: m.dept, cells, ...(note ? { note } : {}), ...(skip ? { skip } : {}) };
    rows.push(row);
    docRows.set(row, d.path);
    filed.push({ file: basename(d.path), path: d.path, ...m });
    return m;
  };
  for (const d of same) {
    const cells = new Map<string, string>();
    for (const [i, k] of docKeys(d).entries()) {
      if (k && colOf.has(k.key) && !cells.get(k.key)) cells.set(k.key, d.fields[i].value);
    }
    pushDoc(d, cells);
  }
  /** 한 부서만 든 엑셀 제출본 → 그 행들 (같은 부서가 다시 낸 판 가리기) */
  const excelFiles: Array<{ path: string; dept: string; rows: GatherRow[] }> = [];
  for (const x of excels) {
    const file = basename(x.path);
    const mine: GatherRow[] = [];
    const fileM = matchDept(roster, { path: x.path, values: [], text: x.text ?? [x.header, ...x.rows].map((r) => r.join(' ')).join('\n') });
    const keys = excelKeys.get(x)!;
    const deptCol = keys.findIndex((k) => k.key === DEPT_KEY);
    const depts = new Map<string, boolean>();
    for (const r of x.rows) {
      const cells = new Map<string, string>();
      keys.forEach((k, i) => { if ((r[i] ?? '').trim()) cells.set(k.key, r[i].trim()); });
      const own = deptCol >= 0 && r[deptCol]?.trim() ? matchDept(roster, { path: '', values: [r[deptCol]], text: '' }) : null;
      const m = own?.in_roster ? own : fileM.dept ? fileM : own ?? fileM;
      const row: GatherRow = { file, dept: m.dept, cells };
      rows.push(row);
      mine.push(row);
      depts.set(m.dept, m.in_roster);
    }
    if (depts.size === 1 && mine[0].dept) excelFiles.push({ path: x.path, dept: mine[0].dept, rows: mine });
    if (!depts.size) depts.set(fileM.dept, fileM.in_roster);
    for (const [dept, in_roster] of depts) filed.push({ file, path: x.path, dept, in_roster });
  }

  let aiCount = 0;
  const required = columns.filter((c) => c.required);
  if (diff.length && p.use_ai && required.length && aiStatus().configured) {
    sendProgress({ current: p.paths.length, total, message: `서식이 다른 문서 ${diff.length}개를 AI로 뽑는 중` });
    const dir = await mkdtemp(join(tmpdir(), 'kordoc-gather-'));
    try {
      const r = await extractTable({ paths: diff.map((d) => d.path), columns: required.map((c) => c.label), output_path: join(dir, 'ai.csv') }, signal);
      const bad = new Map(r.failed.map((f) => [f.path, f.error ?? '']));
      let j = 0;
      for (const d of diff) {
        if (bad.has(d.path)) {
          const m = pushDoc(d, new Map(), 'AI로 뽑지 못해 따로 확인', true);
          separate.push({ path: d.path, dept: m.dept, reason: `AI로 뽑지 못했습니다: ${bad.get(d.path)}` });
          continue;
        }
        const got = r.rows[j++] ?? {};
        pushDoc(d, new Map(required.map((c) => [c.key, (got[c.label] ?? '').trim()])), 'AI로 뽑음 (원문과 대조 필요)');
        aiCount++;
      }
    } catch (err) {
      if (signal.aborted) throw err;
      for (const d of diff) {
        const m = pushDoc(d, new Map(), '서식이 달라 따로 확인', true);
        separate.push({ path: d.path, dept: m.dept, reason: `AI로 뽑지 못했습니다: ${errorText(err)}` });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } else {
    for (const d of diff) {
      const m = pushDoc(d, new Map(), '서식이 달라 따로 확인', true);
      separate.push({ path: d.path, dept: m.dept, reason: d.fields.length ? '서식이 달라 칸을 맞추지 못했습니다' : '표나 누름틀 칸이 없는 문서입니다' });
    }
  }
  for (const f of failed) {
    const m = matchDept(roster, { path: f.path, values: [], text: '' });
    rows.push({ file: basename(f.path), dept: m.dept, cells: new Map(), note: '읽지 못함', skip: true });
    filed.push({ file: basename(f.path), path: f.path, ...m, failed: true });
  }
  // 같은 부서가 고쳐 다시 낸 문서(…_수정.hwpx)는 가장 늦게 고친 판만 합계에 넣는다. 둘 다 넣으면 그 부서가 합계에 두 번 들어갔다.
  // 같은 부서의 같은 문서인지는 판 표시(수정·최종·(2)·날짜)를 뗀 이름으로 본다: 사람마다 따로 낸 문서(…_홍길동)는 모두 센다.
  // 엑셀 제출본은 한 파일에 여러 줄이 정상이라 파일 단위로, 한 부서만 든 파일만 본다 (여러 부서를 모은 표는 판이 아니다)
  const byDept = new Map<string, Array<{ rows: GatherRow[]; file: string; at: number }>>();
  // 담당자·작성자 칸 값도 열쇠에 넣는다: 같은 부서 세 사람이 낸 "조사서.hwpx·조사서 (1).hwpx·조사서 (2).hwpx"(내려받기 번호)를
  // 한 문서의 판으로 보아 마지막 것만 셌다(6+3+2 중 2). 사람이 다르면 판이 아니다
  const personKeys = columns.filter((c) => /담당자|작성자|성\s*명|이\s*름|담\s*당/.test(c.label)).map((c) => c.key);
  const personOf = (list: GatherRow[]) => personKeys.map((k) => norm(list[0]?.cells.get(k) ?? '')).join('/');
  // 엑셀·명단 파일은 한 파일에 여러 사람이 정상이라 사람 열쇠를 쓰지 않는다: 첫 줄 성명이 바뀐 고친 판(첫 줄에 새 사람)을 다른 사람의
  // 문서로 보아 옛 판과 함께 합계에 넣었다(2명 + 3명 = 7, 맞는 값 5)
  const addVersion = async (dept: string, path: string, list: GatherRow[], byPerson = true) => {
    const at = (await stat(path).catch(() => null))?.mtimeMs ?? 0;
    const key = `${dept}|${splitName(path).core}|${byPerson ? personOf(list) : ''}`;
    byDept.set(key, [...(byDept.get(key) ?? []), { rows: list, file: basename(path), at }]);
  };
  for (const [row, path] of docRows) if (!row.skip && row.dept) await addVersion(row.dept, path, [row]);
  for (const x of excelFiles) await addVersion(x.dept, x.path, x.rows, false);
  for (const list of byDept.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => b.at - a.at);
    for (const v of list.slice(1)) {
      for (const row of v.rows) {
        row.skip = true;
        row.note = `같은 부서가 나중에 낸 ${list[0].file}을(를) 합계에 넣고 이 판은 뺐습니다`;
      }
    }
  }
  // 명단 순서 → 파일 이름 순 (부서를 모르면 뒤로)
  const rank = (d: string) => { const i = roster.indexOf(d); return i >= 0 ? i : d ? roster.length : roster.length + 1; };
  rows.sort((a, b) => rank(a.dept) - rank(b.dept) || a.dept.localeCompare(b.dept, 'ko') || a.file.localeCompare(b.file, 'ko'));

  // ── 저장 ──
  sendProgress({ current: p.paths.length, total, message: '엑셀로 저장하는 중' });
  const status = buildStatus(roster, filed, rows, columns);
  const book = buildBook(columns, rows, status, roster.length > 0);
  const title = mostCommon(same.map((d) => d.title)) || mostCommon(docs.map((d) => d.title));
  const name = `${safeFileName(title || stemOf(p.paths[0]), '문서')}_수합.xlsx`;
  const outPath = outputFile({ output_path: p.output_path, output_dir: p.output_dir, source: p.paths[0], name, overwrite: p.overwrite });
  // "같은 파일 바꾸기"(overwrite)는 앞서 만든 엑셀을 덮는다: 그 뒤 엑셀에서 고쳐 저장했으면(크기·수정 시각이 우리가 쓴 것과 다름) 백업을 남긴다
  const xlsx = await buildXlsx(book.sheets);
  const backup = await writeWithBackup(outPath, xlsx, () => atomicWriteFile(outPath, xlsx));
  sendProgress({ current: total, total, message: `${rows.length}줄을 모았습니다` });

  const missing = status.filter((s) => s.in_roster && !s.submitted).map((s) => s.dept);
  return {
    output_path: outPath,
    ...(backup ? { backup_path: backup } : {}),
    rows: rows.length,
    columns: columns.map((c) => ({ label: c.label, required: c.required, ...(book.totals.has(c.key) ? { total: book.totals.get(c.key) } : {}) })),
    // 한글 명단형 표(text 가 있는 것)는 엑셀이 아니라 같은 서식으로 센다 (화면이 "엑셀 3개" 라 했다)
    by_kind: { form: same.length + excels.filter((x) => x.text !== undefined).length, excel: excels.filter((x) => x.text === undefined).length, ai: aiCount },
    separate,
    failed,
    ...(own.size ? { skipped: [...own] } : {}),
    blanks: book.blanks,
    status,
    missing,
    reminder: reminderText(missing, title, p.deadline),
    title,
  };
}

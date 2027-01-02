/** 서식 칸 채우기 — template_fields·template_fill(내장 기안문 2종 또는 사용자 HWPX) · mail_merge(명부 한 줄 = 문서 한 장)
 *
 * 칸은 누름틀(CLICK_HERE) 이름이 먼저, 누름틀이 없는 서식은 라벨-값 표 칸(extractFormSchema).
 * fillHwpx 가 누름틀 이름으로 먼저 채우고 남은 키는 라벨로 찾는다 (원본 서식 바이트 보존).
 */

import { atomicWriteFile } from '../files/io.js';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  extractClickHereFields, extractFormSchema, fillHwpx, formatFillValue, readBuiltinTemplate, readBuiltinTemplateSample, resolveBuiltinTemplate,
} from 'kordoc';
import { sendProgress } from '../../infra/progress.js';
import { errorText } from '../errors.js';
import { parseDoc, readTextFile } from '../converter/index.js';
import { csvDelimiter, parseCsv } from '../excel/csv.js';
import { headerNames, headerRow, cellPlain, isPhoneColumn, onlySerial, tableGrid, tableMerges } from '../excel/index.js';
import { formatOf } from '../files/format.js';
import { claimDir, dropPartial, outputDir, outputFile, safeFileName, stemOf } from '../output/index.js';
import { clearCells, hasBox, type CellAt } from '../fill/cells.js';
import { fillGuarded, fillPlaced, isHeaderField, normLabel, readBack, sameLeft, VALUE_SLOT, varsOf } from '../fill/index.js';
import { anyVar, fillDocVars, hasVar, leftVars, placeVars, splitValues, varKey, type DocVars, type VarList, type VarRows } from '../fill/vars.js';
import { fillRaw } from '../fill/worker.js';
import { holdsPerson, isPrintedLabel } from '../fill/labels.js';
import { kordocPageCount } from '../render/kordoc-preview.js';
import { HEAVY_XML_BYTES, zipXmlBytes } from '../files/zip-read.js';
import { orgAutofill } from './org.js';
import { hiddenSheetNames, readSheetView } from './xlsx-view.js';
import { GUIDE_SHEET } from '../collect/gather.js';
import type { MailMergePlan, RpcMethods } from '../../types/rpc-contract.js';
import { redactText } from '../redact/rules.js';

export interface LoadedTemplate {
  buf: ArrayBuffer;
  /** 결과 파일 이름의 뿌리 */
  name: string;
  source?: string;
  sample: Record<string, string>;
}

const toAB = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export async function loadTemplate(template?: string, path?: string): Promise<LoadedTemplate> {
  if (template) {
    const t = resolveBuiltinTemplate(template);
    if (!t) throw new Error(`내장 서식을 찾을 수 없습니다: ${template}. gian(일반기안문)·gian-simple(간이기안문) 중에서 고르세요.`);
    return { buf: readBuiltinTemplate(t), name: t.aliases[0] ?? t.id, sample: readBuiltinTemplateSample(t) };
  }
  if (!path) throw new Error('서식 파일을 고르세요.');
  const fmt = formatOf(path);
  if (fmt === 'hwp') throw new Error('HWP 서식은 칸 채우기를 못 합니다. 한글에서 HWPX로 저장하거나 편집기에서 여세요.');
  if (fmt !== 'hwpx') throw new Error('칸 채우기는 HWPX 서식만 됩니다.');
  return { buf: toAB(await readFile(path)), name: stemOf(path), source: path, sample: {} };
}

const MULTILINE = /본문|내용|요약|설명|사유|의견/;
type TemplateField = RpcMethods['template_fields'][1]['fields'][number];
const NO_VARS: { vars: DocVars; locked: Set<string> } = { vars: { names: [], lists: [] }, locked: new Set() };
/** 변수 자리의 쓰는 법 (칸 안내 글로 보인다) */
const VAR_GUIDE: Record<DocVars['names'][number]['kind'], string> = {
  value: '', lines: '한 줄에 하나씩 적으면 줄마다 나뉘어 들어갑니다', condition: '비우면 이 글이 문서에서 빠집니다', check: '넣으려면 "예", 비우면 이 글이 문서에서 빠집니다',
};

/** value: 양식에 지금 적힌 값 (값이 든 문서를 양식으로 쓰면 앞 사람 값). body_pii: 칸 밖 본문 문단의 개인정보로 보이는 글 */
export async function templateFields(p: { template?: string; path?: string }): Promise<RpcMethods['template_fields'][1]> {
  const t = await loadTemplate(p.template, p.path);
  const click = await extractClickHereFields(t.buf);
  // 글자로 적은 변수("{{성명}}")와 목록: 내장 서식에는 없다
  const { vars, locked } = t.source ? await varsOf(t.buf) : NO_VARS;
  const withVars = (fields: TemplateField[]): RpcMethods['template_fields'][1] => ({
    fields: anyVar(vars)
      ? placeVars(fields.map((f) => ({ label: f.name, value: f.value ?? '', was: f })), vars, (f) => locked.has(normLabel(f.label)), ({ name, kind }) => ({
        label: name, value: '', was: { name, ...(VAR_GUIDE[kind] ? { label: VAR_GUIDE[kind] } : {}), ...(kind === 'check' ? { check: true } : kind === 'lines' || MULTILINE.test(name) ? { multiline: true } : {}) } as TemplateField,
      })).map((f) => f.was)
      : fields,
    ...(vars.lists.length ? { lists: vars.lists } : {}),
  });
  if (click.length) {
    const seen = new Set<string>();
    return withVars(click.filter((f) => !seen.has(f.name) && seen.add(f.name)).map((f) => ({
        name: f.name,
        ...(f.placeholder?.trim() ? { label: f.placeholder.trim() } : {}),
        // 누름틀 이름은 받은 문서가 정한다: constructor·toString 같은 이름이면 객체의 기본 속성(함수)이 나온다 → 제 것만
        ...((Object.hasOwn(t.sample, f.name) ? t.sample[f.name] : '').includes('\n') || MULTILINE.test(f.name) ? { multiline: true } : {}),
        ...((f.value ?? '').trim() ? { value: (f.value ?? '').trim() } : {}),
      })));
  }
  const r = await parseDoc(p.path!, { images: false, ocr: 'off', keepLayout: true });
  // "항목 | 내용" 같은 표 머리 행은 칸이 아니다
  const value = new Map<string, string>();
  for (const f of extractFormSchema(r.blocks).fields) {
    if (isHeaderField(f.label, f.value)) continue;
    const name = f.label.replace(/\s*\n\s*/g, ' ').trim();
    if (name && !value.has(name)) value.set(name, (f.value ?? '').trim());
  }
  // 칸 밖 본문 문단의 개인정보: 칸이 아니라 지울 수 없으니 알린다(청구서 본문 "청구인 김가온(연락처 010-2345-6789)")
  const body = r.blocks.filter((b) => b.type === 'paragraph').map((b) => b.text ?? '').join('\n');
  const pii = [...new Set(redactText(body).hits.map((h) => body.slice(h.index, h.index + h.length)))].slice(0, 5);
  return {
    ...withVars([...value].map(([name, v]) => ({ name, ...(MULTILINE.test(name) ? { multiline: true } : {}), ...(v ? { value: v } : {}) }))),
    ...(pii.length ? { body_pii: pii } : {}),
  };
}

/** 채운 서식에서 아직 빈 칸(left), 서식에 적혀 있던 개인정보가 남은 칸(kept: 쓰던 문서를 서식으로 준 때), 달라진 쪽 수(pages).
 *  작업 AI·MCP 는 채운 문서를 눈으로 보지 못해, 빈칸이나 앞 사람 주소가 남고 긴 값에 쪽이 넘쳐도 "채움"으로만 알렸다.
 *  varred: 변수까지 채운 문서와 이름표로 채우지 않은 칸 이름 (빈칸·남은 값은 변수를 채우기 전 문서에서 본다: 채운 명단의 전화번호가 앞 사람 값으로 보인다).
 *  칸은 templateFields 와 같은 기준(누름틀이 있으면 누름틀, 없으면 표 칸). 쪽은 둘 다 kordoc 조판으로 세고, 못 세면 뺀다 */
async function afterFill(src: ArrayBuffer, done: ArrayBuffer, filled: Array<{ label: string; value: string }>, signal?: AbortSignal, varred?: { buffer: ArrayBuffer; locked: Set<string> }): Promise<Pick<RpcMethods['template_fill'][1], 'left' | 'kept' | 'pages'>> {
  const click = await extractClickHereFields(done);
  const cells = click.length
    ? click.map((f) => ({ name: f.name, value: f.value ?? '', empty: !(f.value ?? '').trim() }))
    : (await readBack(done)).fields.filter((f) => !isHeaderField(f.label, f.value)).map((f) => ({ name: f.label.replace(/\s*\n\s*/g, ' ').trim(), value: f.value, empty: f.empty }));
  const tight = (t: string) => t.replace(/\s+/g, '');
  /** 이번에 채운 칸인가: 같은 이름의 칸에 넣은 값이 들어 있거나, 칸 글이 넣은 값 그대로 (값만 견주면 다른 칸에 넣은 "1" 이 앞 사람 전화번호 속 글자와 맞는다) */
  const ours = (c: { name: string; value: string }) => filled.some((f) => tight(f.value) === tight(c.value) || (normLabel(f.label) === normLabel(c.name) && tight(c.value).includes(tight(f.value))));
  const names = (of: typeof cells) => [...new Set(of.map((c) => c.name).filter(Boolean))];
  const left = names(cells.filter((c) => c.empty && (click.length || !varred?.locked.has(normLabel(c.name)))));
  const kept = names(cells.filter((c) => !c.empty && !hasVar(c.value) && holdsPerson(c.name, c.value) && !ours(c)));
  signal?.throwIfAborted();
  const count = async (b: ArrayBuffer) => (zipXmlBytes(new Uint8Array(b)) < HEAVY_XML_BYTES ? kordocPageCount(new Uint8Array(b), undefined, signal).catch(() => 0) : 0);
  const [before, after] = await Promise.all([count(src), count(varred?.buffer ?? done)]);
  signal?.throwIfAborted();
  return { ...(left.length ? { left } : {}), ...(kept.length ? { kept } : {}), ...(before && after && before !== after ? { pages: { before, after } } : {}) };
}

const nonEmpty = (values: Record<string, string>) => Object.fromEntries(Object.entries(values ?? {}).filter(([, v]) => typeof v === 'string' && v.trim() !== ''));

export async function templateFill(p: RpcMethods['template_fill'][0], signal?: AbortSignal): Promise<RpcMethods['template_fill'][1]> {
  const values = nonEmpty(p.values);
  // 빈 목록은 넣을 줄이 없다는 뜻이다: 그 목록 줄을 문서에서 지운다
  const rows = p.rows ?? {};
  if (!Object.keys(values).length && !Object.keys(rows).length) throw new Error('채울 값이 없습니다. 칸에 내용을 적으세요.');
  const t = await loadTemplate(p.template, p.path);
  // 사용자 서식(누름틀 없는 표 서식 포함)은 이름 같은 칸이 여러 곳일 수 있다 — 위임인·수임인 줄의 "성명" 두 칸에 같은 값이 들어갔다.
  // 그런 이름은 넣지 않고 알린다(양식 채우기·명부 채우기와 같은 막이). 내장 서식은 누름틀 이름이 계약이라 그대로.
  // 이름이 앞부분만 같은 다른 칸의 글을 지우는 것도 양식 채우기와 같이 막는다("검침시간" 값이 "검침 시간대" 칸의 "항목 구분"을 지웠다).
  // 넣을 칸에 다른 칸 이름이 적혀 있으면("성명(법인명) | 생년월일(…)") 넣지 않고 label_cells 로 알린다(이름 칸이 사람 이름으로 바뀌고 "채움"이었다)
  // 글자로 적은 변수와 목록은 칸을 다 채운 뒤에 (vars.ts)
  const { vars, locked } = t.source ? await varsOf(t.buf) : NO_VARS;
  const { mine, rest } = splitValues(vars, values);
  const checked = t.source ? await fillPlaced(t.buf, rest, undefined, signal, locked) : null;
  const r = checked ? checked.fill : { ...(await fillHwpx(t.buf, values)), rejected: [] as string[] };
  signal?.throwIfAborted();
  const own = anyVar(vars) ? await fillDocVars(r.buffer, vars, mine, rows, signal) : null;
  const noList = Object.keys(rows).filter((k) => !vars.lists.some((l) => varKey(l.name) === varKey(k)));
  // 맞는 칸이 하나도 없으면 원본과 같은 "_채움" 파일을 만들고 "빈칸 0개 채움"으로 끝났다 → 쓰지 않고 서식의 칸 이름을 알린다
  if (!r.filled.length && !own?.filled.length && !own?.lists.length) {
    const names = (await templateFields({ template: p.template, path: p.path }).catch(() => ({ fields: [] }))).fields.map((f) => (t.source && !vars.names.some((n) => n.name === f.name) ? f.label || f.name : f.name)).filter((n) => n && !checked?.labelCells.some((c) => c.key === n)); // 내장 서식은 누름틀 이름이 채우는 열쇠
    const why = (r.rejected.length ? `같은 이름 칸이 여러 곳이라 넣지 않은 이름: ${r.rejected.join(', ')}. ` : '')
      + (checked?.labelCells.length ? `넣을 칸에 다른 칸 이름이나 고르기 표지가 적혀 있어 넣지 않은 이름: ${checked.labelCells.map((c) => `${c.key}("${c.label}" 칸)`).join(', ')}. 그 칸은 편집기에서 직접 채우세요. ` : '');
    throw new Error(`서식에서 맞는 칸을 찾지 못해 채우지 않았습니다. ${why}${names.length ? `서식의 칸 이름: ${names.slice(0, 20).join(', ')}${names.length > 20 ? ' 등' : ''}. 이 이름으로 다시 넣으세요.` : '서식의 칸 이름을 확인해 다시 넣으세요.'}`);
  }
  const again = checked ? sameLeft(checked.fill, Object.keys(rest)) : [];
  const state = p.check ? await afterFill(t.buf, r.buffer, r.filled, signal, own ? { buffer: own.buffer, locked } : undefined) : {};
  // 값을 받지 못해 "{{이름}}" 글자가 남은 변수는 확인을 켜지 않아도 알린다: 그 글자가 든 문서가 그대로 나간다
  const left = [...new Set([...(state.left ?? []), ...(own ? await leftVars(own.buffer) : [])])];
  // 멈췄으면 결과를 만들지 않는다: 작업 AI 를 멈춘 뒤에도 끝까지 채워 "_채움" 파일이 저장 폴더에 생겼다
  signal?.throwIfAborted();
  const name = t.source ? `${t.name}_채움.hwpx` : `${safeFileName(values['제목'] ?? '', t.name)}.hwpx`;
  // 자리를 먼저 잡는다: 같은 서식 채우기 두 건이 같은 이름으로 "성공"하고 파일은 하나만 남았다
  const outPath = outputFile({ output_path: p.output_path, source: t.source, name, claim: true });
  // 쓰기가 실패하면 잡아 둔 빈 파일을 지운다(남으면 0바이트 결과가 폴더에 남았다)
  await atomicWriteFile(outPath, Buffer.from(own?.buffer ?? r.buffer)).catch(async (err) => { await rm(outPath, { force: true }).catch(() => undefined); throw err; });
  return {
    output_path: outPath, filled: [...new Set([...r.filled, ...(own?.filled ?? [])].map((f) => f.label))], unmatched: [...r.unmatched, ...noList], ...(r.rejected.length ? { rejected: r.rejected } : {}),
    ...(checked?.elsewhere.length ? { elsewhere: checked.elsewhere } : {}),
    ...(checked?.labelCells.length ? { label_cells: checked.labelCells } : {}),
    ...(again.length ? { same_left: again } : {}),
    ...state,
    ...(left.length ? { left } : {}),
    ...(own?.lists.length ? { filled_lists: own.lists } : {}),
    ...(own?.notes.length ? { var_notes: own.notes } : {}),
  };
}

/** 명부 → [머리 행, 데이터 행들(엑셀 줄 번호), 건너뛴 숨긴 행 수] — 머리는 칸이 둘 이상 찬 첫 줄(그 위의 정보 줄은 건너뛴다, excel headerRow) */
async function readRoster(dataPath: string): Promise<{ header: string[]; rows: Array<{ row: number; cells: string[] }>; hidden: number }> {
  const fmt = formatOf(dataPath);
  let grid: string[][];
  let merges: NonNullable<ReturnType<typeof tableMerges>> = [];
  // 표 줄 → 명부 줄 번호 (엑셀은 글 없는 줄이 표에서 빠지므로 시트 줄 번호로)
  let rowNo = (i: number) => i + 1;
  let isHidden = (_i: number) => false;
  if (fmt === 'csv' || fmt === 'txt') { const text = await readTextFile(dataPath); grid = parseCsv(text, csvDelimiter(text)); }
  else if (fmt === 'xlsx' || fmt === 'xls') {
    const r = await parseDoc(dataPath, { images: false, ocr: 'off' });
    // 시트마다 이름(제목 블록) 뒤에 표가 온다. 작성 예시·요령 시트는 건너뛴다: 첫 시트가 "작성요령"이면 안내 글을 사람 목록으로 읽었다
    // 숨긴 시트(지난해 명부를 숨겨 둔 것)도 건너뛴다
    const hiddenSheets = fmt === 'xlsx' ? await hiddenSheetNames(await readFile(dataPath)).catch(() => new Set<string>()) : new Set<string>();
    let sheet = '';
    const tables: Array<{ block: (typeof r.blocks)[number]; guide: boolean }> = [];
    for (const b of r.blocks) {
      if (b.type === 'heading') sheet = (b.text ?? '').trim();
      else if (b.type === 'table' && b.table) tables.push({ block: b, guide: GUIDE_SHEET.test(sheet) || hiddenSheets.has(sheet) });
    }
    // 머리 줄(칸 둘 이상)과 그 아래 값 줄이 있는 첫 표: 첫 시트가 제목 한 칸짜리 표지면 "채울 줄이 없습니다"로 멈췄다
    const isRoster = (b: (typeof r.blocks)[number]) => {
      const g = b.table ? tableGrid(b.table) : [];
      const hi = g.findIndex((row) => row.filter((c) => c.trim()).length >= 2);
      return hi >= 0 && g.slice(hi + 1).some((row) => row.some((c) => c.trim()));
    };
    const usable = tables.filter((x) => !x.guide);
    const block = (usable.find((x) => isRoster(x.block)) ?? usable[0] ?? tables[0])?.block;
    const table = block?.table;
    if (!block || !table) throw new Error('명부 시트에서 표를 찾지 못했습니다.');
    grid = tableGrid(table);
    const { sourceRows, sourceCols } = table;
    if (sourceRows) rowNo = (i) => sourceRows[i] + 1;
    // 숫자 칸은 엑셀에 보이는 글로 (010-1234-5678·50%·1,234,000·004321). kordoc 표는 원래 값(1012345678·0.5)만 준다
    if (fmt === 'xlsx' && sourceRows && sourceCols) {
      const view = await readSheetView(await readFile(dataPath), (block.pageNumber ?? 1) - 1);
      grid.forEach((row, i) => row.forEach((_, j) => {
        const shown = view.display.get(`${sourceRows[i]},${sourceCols[j]}`);
        if (shown !== undefined) row[j] = shown;
      }));
      isHidden = (i) => view.hiddenRows.has(sourceRows[i]);
    }
    merges = tableMerges(table) ?? [];
    // 세로로 합친 칸(부서를 여러 사람에 걸쳐 합친 명부)은 합친 줄마다 같은 값으로. 안 채우면 둘째 사람부터 그 칸이 빈 문서가 된다
    for (const m of merges) {
      for (let r = m.r + 1; r < m.r + m.rs && r < grid.length; r++) if (!(grid[r][m.c] ?? '').trim()) grid[r][m.c] = grid[m.r][m.c];
    }
  } else throw new Error('명부는 엑셀(xlsx·xls)이나 CSV 파일로 넣으세요.');
  const filled = (r: string[]) => r.filter((c) => c.trim()).length;
  // 문서 수합과 같은 머리 줄 찾기: 제목 줄 아래의 정보 줄("기준일: … | (단위: 명)"·"제목 | 작성자: 홍길동")을 열 이름으로 읽어 진짜 머리 줄이 첫 사람이 됐다
  let hi = headerRow(grid);
  if (hi < 0) hi = grid.findIndex((r) => filled(r) >= 1);
  if (hi < 0) throw new Error('명부가 비어 있습니다.');
  // 머리 줄에 합친 칸이 있으면 머리가 두 줄 (성명 | 연락처(전화·이메일)). 둘째 줄을 사람 한 명으로 읽지 않게 머리로 합친다
  const head = headerNames(grid, merges, hi);
  if (!head) throw new Error('명부 머리 줄이 세 줄 이상으로 합쳐져 있어 어느 열이 무엇인지 정하지 못했습니다. 엑셀에서 머리 칸 합치기를 풀고 첫 줄에 칸 이름을 한 줄로 적은 뒤 명부를 다시 고르세요.');
  const { depth, names } = head;
  // 같은 이름의 열이 둘이면 뒤 것에 번호를 붙인다 (이름으로 값을 모으므로, 그대로 두면 뒤 열이 앞 열 값을 지운다)
  const seen = new Map<string, number>();
  const header = names.map((c, i) => {
    const name = c || `열${i + 1}`;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n > 1 ? `${name} (${n})` : name;
  });
  // 합계·소계 줄(머리줄 바로 아래에 두는 표가 많다)은 사람이 아니다: 남기면 "합계.hwpx" 문서가 나왔다
  const isTotal = (cells: string[]) => /^(합\s*계|소\s*계|총\s*계|계)$/.test(cells.find((c) => c.trim())?.trim() ?? '');
  // 연번만 미리 적어 둔 안 채운 줄도 사람이 아니다: 양식에 연번 칸이 있으면 연번만 적힌 문서가 나왔다
  const data = grid.map((cells, i) => ({ i, cells })).slice(hi + depth).filter((r) => filled(r.cells) > 0 && !isTotal(r.cells) && !onlySerial(header, r.cells));
  // 엑셀에서 숨긴 행은 문서로 만들지 않는다 (지운 사람·거른 사람)
  const rows = data.filter((r) => !isHidden(r.i)).map((r) => ({ row: rowNo(r.i), cells: r.cells }));
  return { header, rows, hidden: data.length - rows.length };
}

const squash = (s: string) => s.replace(/\s+/g, '');

/** 날짜·전화 열은 같은 모양으로 (날짜 2026-10-01 → 2026. 10. 1., 전화 01012345678 → 010-1234-5678). 모양이 다르면 그대로 */
function formatCell(column: string, v: string): string {
  const c = squash(column);
  const t = v.trim();
  // 엑셀 날짜·시각 칸은 열 이름과 상관없이 ISO 글(2026-10-01T09:00:00)로 온다 → 2026. 10. 1. 09:00 (자정이면 날짜만)
  const iso = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?Z?$/.exec(t);
  // 시각만 든 칸(9:00)은 날짜 0 일(1899-12-30·31, 1900-01-01)에 시각이 붙어 온다 → 시각만
  if (iso && /^(?:1899-12-3[01]|1900-01-01)$/.test(`${iso[1]}-${iso[2]}-${iso[3]}`)) return `${iso[4]}:${iso[5]}`;
  if (iso) return `${+iso[1]}. ${+iso[2]}. ${+iso[3]}.${iso[4] === '00' && iso[5] === '00' ? '' : ` ${iso[4]}:${iso[5]}`}`;
  // 시각 없는 날짜 칸은 2026-10-01 로 온다: 열 이름이 "교육 일시"처럼 "일"로 끝나지 않아도 날짜로
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return formatFillValue(t, 'date:yyyy. m. d.');
  if (/(일자|날짜|일)$/.test(c) && /^(\d{4}[-./년\s]+\d{1,2}[-./월\s]+\d{1,2}[.일\s]*|\d{8})$/.test(t)) return formatFillValue(t, 'date:yyyy. m. d.');
  // 전화를 세거나 값을 매긴 열은 아니다: "전화 요금" 21,234,567 이 02-123-4567 로 통지서에 들어갔다
  if (isPhoneColumn(c)) {
    // 일반 서식 숫자 칸은 앞의 0 이 빠진 채 온다 (1012345678 → 010-1234-5678, 21234567 → 02-123-4567).
    // 8자리는 서울(02)만: 1588·1644 같은 대표번호는 0 을 붙이면 없는 번호가 된다
    const num = /^(?:2\d{7,8}|[13-7]\d{8,9})$/.test(t) ? `0${t}` : t;
    if (/^[\d\s()-]{9,15}$/.test(num)) return formatFillValue(num, 'phone');
  }
  // 우편번호 04524 가 숫자 칸이면 4524 로 온다
  if (/우편번호/.test(c) && /^\d{4}$/.test(t)) return `0${t}`;
  return v;
}

type MergeParams = RpcMethods['mail_merge'][0];
type RosterRow = { row: number; cells: string[] };

/** 목록 항목마다 같은 이름의 명부 열 */
const matchLists = (lists: VarList[], header: string[]): NonNullable<MailMergePlan['lists']> => lists.map((l) => ({
  name: l.name,
  fields: l.fields.map((f) => { const column = header.find((h) => varKey(h) === varKey(f)); return { name: f, ...(column !== undefined ? { column } : {}) }; }),
}));
/** 명부 열이 하나라도 들어가는 목록이 있나: 그런 서식은 명부 한 줄이 아니라 여러 줄이 문서 한 장이다 */
const rowsInList = (plan: MailMergePlan) => !!plan.lists?.some((l) => l.fields.some((f) => f.column));

/** 문서 한 장에 들어갈 명부 줄들: 목록 서식은 기준 열의 값이 같은 줄끼리(기준이 없으면 전부), 그 밖은 한 줄씩 */
function groupRows(plan: MailMergePlan, rows: RosterRow[], by: number): RosterRow[][] {
  if (!rowsInList(plan)) return rows.map((r) => [r]);
  if (by < 0) return [rows];
  const groups = new Map<string, RosterRow[]>();
  for (const r of rows) {
    const key = (r.cells[by] ?? '').trim();
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()];
}

/** 명부 열 ↔ 양식 칸 짝: 열마다 실제로 채워 보고 어느 칸에 들어가는지 잰다.
 *  blocked: 이름이 앞부분만 같은 다른 칸이라 막은 칸(정규화 이름), clear: 채우면서 지울 칸(공백 값), cells: 채운 뒤 비울 앞 사람 개인정보 칸. 만들기는 이것을 모든 줄에 그대로 넘긴다(줄마다 다시 읽지 않는다) */
async function planMerge(p: MergeParams, t: LoadedTemplate, header: string[], rows: RosterRow[], hidden = 0, signal?: AbortSignal): Promise<{ plan: MailMergePlan; blocked: Set<string>; clear: Record<string, string>; cells: CellAt[]; vars: DocVars }> {
  const tf = await templateFields({ template: p.template, path: p.template_path });
  const { vars, locked } = t.source ? await varsOf(t.buf) : NO_VARS;
  const lists = matchLists(vars.lists, header);
  const names = tf.fields.map((f) => f.name);
  const valueOf = (name: string) => tf.fields.find((f) => f.name === name)?.value;
  const sample = (c: number) => rows.map((r) => (r.cells[c] ?? '').trim()).find(Boolean);
  // 명부 열이 이름이 앞부분만 같은 다른 칸("검침시간" 열 → "검침 시간대" 칸, "신고" 열 → "신고인" 칸)의 글을 지우면 그 칸을 막는다.
  // 양식 채우기와 같은 막이(fillPlaced)를 모든 열을 넣고 한 번 돌려 정한다. 같은 이름 칸이 여러 곳이라 넣지 않는 열(rejected)과
  // 넣을 칸에 다른 칸 이름이 적혀 있어 넣지 않는 열(labelCells)도 여기서: 법령 서식 563개 중 40개에서 옆 칸 이름이 모든 문서에서 지워졌다
  const samples = Object.fromEntries(header.map((name, c) => [name, sample(c) ?? name]));
  // 글자로 적은 변수에 넣는 열은 이름표 칸을 찾지 않는다
  const { fill: all, blocked, labelCells } = await fillPlaced(t.buf, splitValues(vars, samples).rest, undefined, signal, locked);
  const inList = (name: string) => lists.find((l) => l.fields.some((f) => f.column === name))?.name;
  const rejected = all.rejected;
  const dropped = (name: string) => rejected.includes(name) || labelCells.some((x) => x.key === name);
  const again = sameLeft(all, header);
  const columns: MailMergePlan['columns'] = [];
  for (const [c, name] of header.entries()) {
    // 열마다 양식을 채워 본다(열 60개·큰 양식이면 수십 초): 화면이 다시 부르며 앞 것을 멈추면 여기서 끝낸다
    signal?.throwIfAborted();
    const v = sample(c) ?? name;
    const own = vars.names.find((n) => varKey(n.name) === varKey(name));
    const more = { ...(sample(c) ? { sample: sample(c) } : {}), ...(inList(name) ? { list: inList(name) } : {}), ...(lists.length ? { groups: new Set(rows.map((r) => (r.cells[c] ?? '').trim())).size } : {}) };
    if (own) { columns.push({ name, fields: [own.name], ...more }); continue; }
    // 꼭 맞는 칸이 하나면 그 칸만(주소 열이 주소지 칸까지 짝으로 보이지 않게). 같은 이름 칸이 여러 곳이라 막이가 뺐으면 그 칸들을 다 보여
    // rejected 로 알린다
    const g = await fillGuarded(t.buf, { [name]: v }, blocked, signal);
    // 큰 표 서식은 작업자에서(fillRaw): 여기서 kordoc 채우기를 바로 불러, 거절된 열마다 엔진이 표 크기만큼 멈췄다(5천 행 표 2초, 2만 행 표 40초)
    const res = g.rejected.length ? await fillRaw(t.buf, { [name]: v }, blocked, signal) : g;
    columns.push({ name, fields: [...new Set(res.filled.map((f) => f.label.replace(/\s*\n\s*/g, ' ').trim()))], ...more });
  }
  const fieldOf = (f: string) => columns.find((c) => !dropped(c.name) && c.fields.some((x) => squash(x) === squash(f)))?.name;
  // 막은 칸은 어떤 값으로도 채우지 못한다: 기관 정보로 채운다거나 빈칸으로 지운다고 보이면 만든 문서와 다르다 → 양식 값이 그대로 남는 칸으로
  const isVar = (name: string) => vars.names.some((n) => varKey(n.name) === varKey(name));
  const isBlocked = (name: string) => !isVar(name) && blocked.has(normLabel(name));
  const free = names.filter((f) => !fieldOf(f) && !isBlocked(f));
  const auto = (p.org ?? !p.template_path) ? { ...orgAutofill(free).values } : {};
  // 기관 정보도 같은 막이로: 내 기관 이름·연락처가 옆 칸 이름을 지우면 넣지 않는다 (내장 서식은 누름틀 이름이 계약이라 그대로)
  if (p.template_path && Object.keys(auto).length) {
    const kept = Object.fromEntries(Object.entries(samples).filter(([name]) => !dropped(name)));
    for (const x of (await fillPlaced(t.buf, splitValues(vars, { ...auto, ...kept }).rest, undefined, signal, locked)).labelCells) delete auto[x.key];
  }
  // 칸 이름은 받은 서식이 정한다(constructor 같은 이름이면 객체의 기본 속성이 나온다) → 제 것만
  const org = (name: string) => (!isBlocked(name) && Object.hasOwn(auto, name) ? auto[name] : undefined);
  // 명부·기관 정보로 채우지 않는 칸에 양식 값이 적혀 있으면(값이 든 문서를 양식으로 씀) 앞 사람 값이 모든 문서에 남는다:
  // 개인정보로 보이는 값은 빈칸으로 채우고(clears), 그 밖의 값(처리기간 "20일" 같은 인쇄 글일 수 있다)은 남기고 알린다
  const unfilled = (name: string) => !fieldOf(name) && !org(name);
  const plan: MailMergePlan = {
    rows: rows.length,
    columns,
    fields: names.map((name) => {
      const v = unfilled(name) ? valueOf(name) : undefined;
      return { name, ...(fieldOf(name) ? { column: fieldOf(name) } : org(name) ? { org: org(name) } : {}), ...(v ? (looksPersonal(v) && !isBlocked(name) ? { clears: true } : { value: v }) : {}) };
    }),
    rejected,
    ...(lists.length ? { lists } : {}),
    ...(labelCells.length ? { label_cells: labelCells } : {}),
    ...(again.length ? { same_left: again } : {}),
    ...(hidden ? { hidden_rows: hidden } : {}),
    ...(tf.body_pii?.length ? { body_pii: tf.body_pii } : {}),
  };
  // 빈칸으로 지울 칸 값(공백). 같은 이름 칸이 여러 곳이면 채우기가 거절해 남으므로 leftovers 가 자리(cells)로 지운다
  const clear = Object.fromEntries(plan.fields.filter((f) => f.clears).map((f) => [f.name, ' ']));
  return { plan, blocked, clear, cells: p.template_path ? await leftovers(t.buf, plan, blocked, clear, valueOf, isBlocked, vars, signal) : [], vars };
}

const looksPersonal = (v: string) => redactText(v).hits.length > 0;

const orgValues = (plan: MailMergePlan) => Object.fromEntries(plan.fields.filter((f) => f.org).map((f) => [f.name, f.org!]));
const usedColumns = (plan: MailMergePlan) => plan.columns.filter((c) => c.fields.length && !plan.rejected.includes(c.name) && !plan.label_cells?.some((x) => x.key === c.name)).map((c) => c.name);

/** 값이 든 문서를 양식으로 썼을 때 만든 문서에 남는 앞 사람 값: 견본 한 장을 실제로 채워 다시 읽고 원본과 견준다.
 *  같은 이름 칸이 두 곳(신청인·보호자)이면 명부·지우기가 앞 칸만 바꾸거나 거절돼 둘째 칸의 번호가 만든 문서마다 남고 "지웁니다"라고 했다
 *  (법령 서식에 앞 사람 값을 넣어 양식으로 쓴 26개 중 12개). 개인정보로 보이는 칸은 자리로 지울 목록(cells)으로 돌려주고,
 *  지우지 못해 남는 값은 plan 의 value·body_pii 로 알린다(plan 을 고친다) */
async function leftovers(src: ArrayBuffer, plan: MailMergePlan, blocked: Set<string>, clear: Record<string, string>, valueOf: (name: string) => string | undefined, isBlocked: (name: string) => boolean, vars: DocVars, signal?: AbortSignal): Promise<CellAt[]> {
  const before = await readBack(src);
  const pii = [...new Set(redactText(before.markdown).hits.map((h) => before.markdown.slice(h.index, h.index + h.length)))];
  const click = (await extractClickHereFields(src)).length > 0;
  const sq = (s: string) => s.replace(/\s+/g, '');
  // 양식에 이미 적힌 내 기관 값은 앞 사람 값이 아니다: 기관 정보로 채운 칸이 원본과 같은 글이라 "남은 값"으로 보고 내 이메일·팩스를 지웠다
  const org = orgValues(plan);
  const ours = new Set(Object.values(org).map(sq));
  /** 칸 이름마다 값 칸들 (칸 목록 자리 줄에서 그 열부터 오른쪽으로 같은 글인 첫 칸) */
  const at = new Map<string, CellAt[]>();
  for (const f of click ? [] : before.fields) {
    if (f.table === undefined || !f.value.trim() || isHeaderField(f.label, f.value) || hasVar(f.value)) continue;
    const row = before.tables[f.table]?.[f.row] ?? [];
    const col = row.findIndex((c, k) => k >= f.col && sq(c) === sq(f.value));
    const name = f.label.replace(/\s*\n\s*/g, ' ').trim();
    if (col >= 0 && !ours.has(sq(row[col]))) at.set(name, [...(at.get(name) ?? []), { table: f.table, row: f.row, col, was: row[col] }]);
  }
  // 빈 양식이면(개인정보로 보이는 글도, 사람 값이 든 칸도 없음) 채워 보지 않는다
  const used = before.fields.some((f) => !hasVar(f.value) && holdsPerson(f.label, f.value));
  if (!pii.length && !used) return [];
  /** 남으면 알릴 값인가: 개인정보로 보이거나, 사람 값이 든 문서의 칸 글 가운데 이름표·값 자리·선택지가 아닌 것("이한결"·"가온시 한빛로 12") */
  const isValue = (v: string) => looksPersonal(v) || (used && !isPrintedLabel(v) && !VALUE_SLOT.test(normLabel(v)) && !hasBox(v));

  const fill = splitValues(vars, { ...clear, ...org, ...Object.fromEntries(usedColumns(plan).map((name, i) => [name, `명부${i + 1}`])) }).rest;
  const sim = await fillGuarded(src, fill, blocked, signal);
  let after = await readBack(sim.buffer);
  const stays = (c: CellAt) => sq(after.tables[c.table]?.[c.row]?.[c.col] ?? '') === sq(c.was);
  const cells = [...at].filter(([name]) => !isBlocked(name)).flatMap(([, list]) => list.filter((c) => looksPersonal(c.was) && stays(c)));
  if (cells.length) after = await readBack(await clearCells(sim.buffer, cells));
  for (const f of plan.fields) {
    const list = at.get(f.name) ?? [];
    const left = [...new Set(list.filter((c) => stays(c) && isValue(c.was)).map((c) => c.was.replace(/\s+/g, ' ').trim()))];
    if (cells.some((c) => list.includes(c) && !stays(c))) f.clears = true;
    // 칸 안 이름표가 있으면 번호만 지운다: 이름표("자택:") 말고 글이 남으면("성명: 이한결 전화:") 남는 값으로 알린다
    for (const c of cells) {
      const rest = list.includes(c) ? (after.tables[c.table]?.[c.row]?.[c.col] ?? '').replace(/\s+/g, ' ').trim() : '';
      if (rest && !stays(c) && /[가-힣A-Za-z0-9]/.test(rest.replace(/[^\s:：]+\s*[:：]/g, ''))) left.push(rest);
    }
    // 표 밖 줄("전화: 010-…")은 자리로 지울 수 없다: 같은 이름 줄이 둘이라 공백 채우기가 거절됐으면 남는 값으로 알린다
    const loose = f.clears && !list.length ? valueOf(f.name) ?? '' : '';
    if (loose && sq(after.markdown).includes(sq(loose))) left.push(loose);
    if (f.clears && left.length && !cells.some((c) => list.includes(c) && !stays(c))) delete f.clears;
    if (left.length) f.value = left.join(', ');
  }
  const told = [...plan.fields.map((f) => f.value ?? ''), ...Object.values(org)].join('\n');
  const body = pii.filter((v) => after.markdown.includes(v) && !told.includes(v)).slice(0, 5);
  if (body.length) plan.body_pii = body;
  else delete plan.body_pii;
  return cells.filter((c, i) => !stays(c) && cells.findIndex((x) => x.table === c.table && x.row === c.row && x.col === c.col) === i);
}

/** 명부 읽기 (roster_read): 여러 장 만들기와 같은 읽기(엑셀 표시 형식·머리 줄 찾기·작성요령·숨긴 시트 건너뛰기)에 날짜·전화 모양 맞춤.
 *  서식 채우기의 "명부에서 가져오기"가 엑셀 원래 값(1012345678·0.5)을 넣고 제목 줄이 있는 명부를 못 읽었다 */
export async function rosterRead(p: { path: string }): Promise<{ header: string[]; rows: Array<{ row: number; cells: string[] }> }> {
  const { header, rows } = await readRoster(p.path);
  return { header, rows: rows.map((r) => ({ row: r.row, cells: header.map((h, c) => formatCell(h, r.cells[c] ?? '')) })) };
}

/** 명부와 양식을 보고 어느 열이 어느 칸에 들어가는지 미리 (mail_merge_plan) */
export async function mailMergePlan(p: MergeParams, signal?: AbortSignal): Promise<MailMergePlan> {
  const t = await loadTemplate(p.template, p.template_path);
  const { header, rows, hidden } = await readRoster(p.data_path);
  signal?.throwIfAborted();
  const { plan } = await planMerge(p, t, header, rows, hidden, signal);
  // 화면에 보일 칸 이름·남는 값은 kordoc 칸 글의 표지를 걷는다("단가(US\$5)"·"면적(30m<sup>2</sup>)" 로 보였다).
  // 엔진 안(채우기·남는 값 견주기)은 kordoc 꼴 그대로 쓴다
  return {
    ...plan,
    columns: plan.columns.map((c) => ({ ...c, fields: c.fields.map(cellPlain) })),
    fields: plan.fields.map((f) => ({ ...f, name: cellPlain(f.name), ...(f.value ? { value: cellPlain(f.value) } : {}) })),
  };
}

export async function mailMerge(
  p: MergeParams,
  signal: AbortSignal,
): Promise<RpcMethods['mail_merge'][1]> {
  const t = await loadTemplate(p.template, p.template_path);
  const { header, rows } = await readRoster(p.data_path);
  if (!rows.length) throw new Error('명부에 채울 줄이 없습니다. 첫 줄은 칸 이름, 둘째 줄부터 값을 넣으세요.');
  const nameCol = p.name_column ? header.indexOf(p.name_column.trim()) : -1;
  if (p.name_column && nameCol < 0) throw new Error(`명부에 '${p.name_column.trim()}' 열이 없습니다. 파일 이름에 쓸 열은 명부 첫 줄에 있는 이름(${header.slice(0, 6).join(', ')})으로 적으세요.`);

  const groupCol = p.group_column ? header.indexOf(p.group_column.trim()) : -1;
  if (p.group_column && groupCol < 0) throw new Error(`명부에 '${p.group_column.trim()}' 열이 없습니다. 한 장에 모을 기준은 명부 첫 줄에 있는 이름(${header.slice(0, 6).join(', ')})으로 적으세요.`);

  // 미리보기와 같은 짝: 미리보기가 막은 칸(이름이 앞부분만 같은 다른 칸)은 모든 줄에서 막는다
  const { plan, blocked, clear, cells: leftover, vars } = await planMerge(p, t, header, rows, 0, signal);
  const atLabel = plan.label_cells ?? [];
  const used = usedColumns(plan);
  const inLists = rowsInList(plan);
  if (!used.length && !inLists) {
    if (atLabel.length) throw new Error(`명부 열을 넣을 칸에 다른 칸 이름이나 고르기 표지가 적혀 있어 넣지 않았습니다: ${atLabel.map((x) => `'${x.key}' 열("${x.label}" 칸)`).join(', ')}. 한글에서 양식의 이름 칸 옆에 빈칸을 만들어 저장한 뒤 다시 하세요.`);
    const want = [...plan.fields.filter((f) => !f.org).map((f) => f.name), ...(plan.lists ?? []).flatMap((l) => l.fields.map((f) => f.name))].slice(0, 5);
    throw new Error(`명부 열 이름이 양식 칸과 하나도 맞지 않습니다. 명부 첫 줄을 양식 칸 이름${want.length ? `(${want.join(', ')})` : ''}으로 고친 뒤 다시 하세요.`);
  }
  const org = orgValues(plan);
  const groups = groupRows(plan, rows, groupCol);
  /** 줄마다 값이 달라 한 칸에 넣지 못한 열 (목록 서식에서 목록 밖의 칸) */
  const mixed = new Set<string>();

  // 폴더는 첫 장을 만들 때 만든다 (하나도 못 만들면 빈 폴더를 남기지 않는다).
  // 저장 위치를 골랐어도 그 아래 하위 폴더에: 명부 수백 장이 고른 폴더에 바로 쏟아져 다른 파일과 섞였다(64차)
  const parent = p.output_dir ?? outputDir({ source: p.data_path });
  // 폴더 이름은 첫 장을 만들 때 만들면서 잡는다(claimDir): 미리 고르기만 하면, 같은 이름을 고른 다른 작업(다른 폴더의 같은 이름 명부)과
  // 한 폴더에 두 명부의 문서가 섞였다(같은 이름 문서는 " (2)" 가 붙어 누구 것인지 알 수 없었다)
  const wanted = join(parent, safeFileName(`${t.name}_${stemOf(p.data_path)}`));
  let dir = '';
  const outputs: string[] = [];
  const failed: Array<{ row: number; seq: number; error: string }> = [];
  // 빈칸으로 지우는 칸(clear)의 거절은 열이 아니라 여기 넣지 않는다: 명부에 없는 "휴대전화"가 넣지 않은 열로 나왔다
  const rejected = new Set<string>(plan.rejected);
  const parentExisted = existsSync(parent);
  try {
    for (const [i, group] of groups.entries()) {
      const r = group[0];
      signal.throwIfAborted();
      sendProgress({ current: i + 1, total: groups.length, message: `${i + 1}/${groups.length}번째 문서 만드는 중` });
      try {
        const cellOf = (x: RosterRow, h: string) => formatCell(h, x.cells[header.indexOf(h)] ?? '');
        // 여러 줄이 한 장이면 줄마다 같은 값만 칸에 넣는다: 첫 사람의 연락처가 부서 연락처로 들어가지 않게
        const cells = Object.fromEntries(used.map((h) => {
          const same = group.every((x) => cellOf(x, h).trim() === cellOf(r, h).trim());
          if (!same) mixed.add(h);
          return [h, same ? cellOf(r, h) : ''];
        }));
        const lists: VarRows = Object.fromEntries((plan.lists ?? []).map((l) => [l.name, l.fields.some((f) => f.column)
          ? group.map((x) => Object.fromEntries(l.fields.map((f) => [f.name, f.column === undefined ? '' : cellOf(x, f.column)]))) : []]));
        if (!Object.keys(nonEmpty(cells)).length && !inLists) throw new Error(`양식에 넣을 값이 비어 있습니다. 명부의 ${used.slice(0, 4).map((u) => `'${u}'`).join(', ')} 열에 값을 넣으세요.`);
        // 명부에서 비어 있는 칸은 빈칸으로 채운다(공백 한 칸). 값이 적힌 문서를 양식으로 쓰면, 건너뛴 칸에 양식에 있던 앞 사람 값이
        // 그대로 남아 다른 사람의 연락처·비고가 든 문서가 나간다
        const fromRoster = Object.fromEntries(Object.entries(cells).map(([h, v]) => [h, v.trim() === '' ? ' ' : v]));
        // 변수는 값이 없으면 빈 글로 (공백을 넣으면 "비우면 빠지는 글"이 남고, 두면 "{{성명}}" 글자가 나간다)
        const { mine, rest } = splitValues(vars, { ...clear, ...org, ...fromRoster });
        const blankVars = Object.fromEntries(vars.names.map((n) => [n.name, (mine[n.name] ?? '').trim() ? mine[n.name] : '']));
        const res = await fillGuarded(t.buf, rest, blocked, signal); // clear·leftover: 양식에 남은 앞 사람의 개인정보 칸은 빈칸으로
        res.rejected.filter((x) => used.includes(x)).forEach((x) => rejected.add(x));
        // 지울 칸(leftover)은 자리로 찾으므로 목록이 표 줄을 늘리기 전에 지운다
        const cleared = await clearCells(res.buffer, leftover);
        const own = anyVar(vars) ? await fillDocVars(cleared, vars, blankVars, lists, signal) : null;
        if (!res.filled.length && !own?.filled.length && !own?.lists.length) {
          throw new Error('이 줄의 값이 양식 칸에 하나도 들어가지 않았습니다. 명부 첫 줄의 열 이름을 양식 칸 이름에 맞추세요.');
        }
        // 이름 열 값도 칸에 넣는 모양으로(날짜·시각 "2026-10-01T09:30:00" → "2026. 10. 1. 09:30").
        // 이름 열이 빈 줄은 명부 줄 번호로(명부 3행 사람이 "청구서_2"로 나왔다). 이름 열을 안 고르면 화면 안내대로 순번(1, 2, 3)
        const at = nameCol >= 0 ? nameCol : inLists ? groupCol : -1;
        const base = at >= 0 ? safeFileName(formatCell(header[at], r.cells[at] ?? ''), '') : '';
        dir ||= claimDir(wanted);
        const outPath = outputFile({ output_dir: dir, name: `${base || `${t.name}_${at >= 0 ? r.row : i + 1}`}.hwpx`, claim: true });
        await atomicWriteFile(outPath, Buffer.from(own?.buffer ?? cleared)).catch(async (err) => { await rm(outPath, { force: true }).catch(() => undefined); throw err; });
        outputs.push(outPath);
      } catch (err) {
        if (signal.aborted) throw err;
        // seq: 몇 번째 문서인지(순번 이름의 번호), row: 명부(엑셀) 줄 번호. 알림은 둘을 같이 적는다
        failed.push({ row: r.row, seq: i + 1, error: errorText(err) });
      }
    }
    // 마지막 줄을 쓰는 동안 멈췄으면 끝난 것으로 내지 않는다: 화면은 멈춤으로 보는데 만든 문서가 남아 다시 하면 "(2)" 가 섞였다
    signal.throwIfAborted();
  } catch (err) {
    // 멈추면 이번에 만든 문서와 (비었으면) 폴더를 지운다: 응답이 오지 않아 화면은 0개로 알고, 다시 하면 이름에 (2) 가 붙은 문서가 섞였다
    // 이번에 만든 폴더만 비었을 때 지운다
    if (signal.aborted) {
      await dropPartial(outputs, dir);
      // 고른 저장 위치도 이번에 만들었고 비었으면 지운다
      if (!parentExisted) await dropPartial([], parent);
    }
    throw err;
  }
  // 한 장도 못 만들었으면 이번에 만든 빈 하위 폴더(와 저장 위치)를 남기지 않는다
  if (!outputs.length) {
    await dropPartial([], dir);
    if (!parentExisted) await dropPartial([], parent);
  }
  return { outputs, failed, output_dir: outputs.length ? dir : '', rejected: [...rejected], ...(atLabel.length ? { label_cells: atLabel } : {}), ...(plan.same_left ? { same_left: plan.same_left } : {}), ...(mixed.size ? { mixed: [...mixed] } : {}) };
}

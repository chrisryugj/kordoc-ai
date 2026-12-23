/** 표 뽑기 (tables_extract) — kordoc extractTables 분류(데이터표·레이아웃·불확실) → XLSX·CSV·MD
 *
 * 레이아웃 표(조직도·비상연락망처럼 표를 그림판으로 쓴 것)는 only_data 로 거를 수 있다.
 */

import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { writeClaimed } from '../files/io.js';
import { formatOf } from '../files/format.js';
import { blocksToMarkdown, collectTableBlocks, extractTables, formatFillValue, type IRTable } from 'kordoc';
import { decodeText, parseBytes } from '../converter/index.js';
import { unmarkIr } from '../converter/marks.js';
import type { TablesResult } from '../../types/rpc-contract.js';
import { sendProgress } from '../../infra/progress.js';
import { registerJob, runJob } from '../../infra/worker.js';
import { outputFile, stemOf } from '../output/index.js';
import { assertPageSpec, kordocPages, parsePageSpec } from '../render/index.js';
import { csvDelimiter, parseCsv, toCsv } from './csv.js';
import { buildXlsx, type Sheet } from './xlsx.js';
import { headOf } from '../../../studio-plugin/whole-cut.mjs';

type Kind = TablesResult['tables'][number]['kind'];

const KIND: Record<string, Kind> = { 'semantic-table': 'data', 'non-tabular-layout': 'layout', uncertain: 'uncertain' };
const KIND_LABEL: Record<Kind, string> = { data: '자료표', layout: '배치용 표', uncertain: '판단 보류' };

/** 칸 글의 마크다운 링크 [글](주소) 를 사람이 읽는 꼴로 (kordoc 4.25.35 부터 XLSX 칸에도 링크가 실린다: 엑셀로 내보내면 기호가 그대로 찍혔다).
 *  메일 주소·주소 그대로인 링크는 글만, 그 밖은 "글 (주소)" */
export function plainLinks(text: string): string {
  return text.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => {
    const bare = url.replace(/^mailto:/i, '');
    return !label || label === url || label === bare ? (label || bare) : `${label} (${url})`;
  });
}

/** kordoc 이 칸 글에 넣은 표지를 걷는다: 첨자·밑줄 태그(<sup>·<sub>·<u>)는 빼고, 원문 글자 표시("\<u>"·"\$": 원문의 태그 꼴 글자와 $ 앞 역슬래시)는 글자로.
 *  엑셀에 보이는 글과 같게: kordoc 4.26.1 부터 엑셀 칸의 첨자도 태그로 와서 통계표 "고용률1)" 이 "고용률<sup>1)</sup>" 로, "US$5" 는 "US\$5" 로
 *  결과 엑셀·CSV·명부 열 이름에 찍혔다 */
export function cellPlain(text: string): string {
  if (!/[<$]/.test(text)) return text;
  return unmarkIr(text.replace(/(?<!\\)<\/?(?:su[bp]|u)>/g, ''));
}

/** 표 → 칸 글 격자 (병합으로 덮인 칸은 빈 글, 링크는 글로, kordoc 표지는 걷고). raw: kordoc 이 읽지 않은 표(CSV)는 적힌 글자 그대로 */
export function tableGrid(t: IRTable, raw = false): string[][] {
  return Array.from({ length: t.rows }, (_, r) => Array.from({ length: t.cols }, (_, c) => {
    const text = plainLinks(t.cells[r]?.[c]?.text ?? '');
    return raw ? text : cellPlain(text);
  }));
}

/** hi 번째 줄부터의 머리: 머리 줄에 합친 칸이 있으면 두 줄 (성명 | 연락처 > 전화·이메일, 부서 | 희망인원 > 남·여).
 *  아랫줄 이름을 열 이름으로, 같은 아랫줄 이름이 여럿이면 윗줄을 앞에 (1학기 점수·2학기 점수). 세 줄 이상이면 null */
export function headerNames(grid: string[][], merges: NonNullable<Sheet['merges']>, hi: number): { names: string[]; depth: 1 | 2 } | null {
  const clean = (s: string | undefined) => (s ?? '').replace(/\s*\n\s*/g, ' ').trim();
  const headMerges = merges.filter((m) => m.r === hi && (m.rs > 1 || m.cs > 1));
  const cover = (c: number, m: { c: number; cs: number }) => c >= m.c && c < m.c + m.cs;
  // 두 줄 머리면 가로로 합친 칸 밖의 열은 위아래로 합쳤거나 아랫줄이 비었다. 아랫줄에 값이 있으면 그 줄은 자료다
  // (가로로 합친 칸 하나만 있는 한 줄 머리를 두 줄로 보면 첫 자료 줄이 열 이름이 됐다)
  const twoRow = headMerges.length > 0 && grid[hi].every((_, c) => headMerges.some((x) => (x.cs > 1 || x.rs > 1) && cover(c, x)) || !clean(grid[hi + 1]?.[c]));
  if (!twoRow) return { names: grid[hi].map((c) => clean(c)), depth: 1 };
  if (headMerges.some((m) => m.rs > 2) || merges.some((m) => m.r === hi + 1 && m.cs > 1)) return null;
  const pairs = grid[hi].map((_, c) => {
    const m = headMerges.find((x) => cover(c, x));
    const top = clean(m ? grid[hi][m.c] : grid[hi][c]);
    // 위아래로 합친 머리 칸은 아랫줄이 없다
    const under = headMerges.some((x) => x.rs > 1 && cover(c, x)) ? '' : clean(grid[hi + 1]?.[c]);
    return [top, under] as const;
  });
  return { names: pairs.map(([top, under]) => (!under ? top : top && top !== under && pairs.filter(([, u]) => u === under).length > 1 ? `${top} ${under}` : under)), depth: 2 };
}

/** 머리 줄(열 이름 줄)의 자리: 칸이 둘 이상 찬 첫 줄. 그 위의 정보 줄은 건너뛴다 (없으면 -1). 문서 수합(sheetRows)과 명부 읽기(readRoster)가 같이 쓴다:
 *  명부 읽기만 "칸이 둘 이상 찬 첫 줄"로 보아 "기준일: 2026. 12. 1. | (단위: 명)"·"교육 대상자 명부 | 작성자: 홍길동" 줄이 열 이름이 되고 진짜 머리 줄이 첫 사람이 됐다.
 *  정보 줄은 셋 가운데 하나:
 *   - "이름: 값" 칸으로만 된 줄 ("부서명: 총무과 | 작성자: 홍길동"). 설문 문항에 번호를 붙인 줄("문1: 만족도 | 문2: 건의사항")은 머리 줄이다
 *   - 칸이 둘뿐이고 단위·작성일·기준일을 적은 칸이 든 줄 ("제목 | (단위: 명)"·"제목 | 단위 천원"). 연도만 적힌 진짜 머리 줄("2025년 실적 | 2026년 목표"),
 *     그 낱말뿐인 열 이름("품목 및 규격 내용 | 단위"·"작성일 | 작성자 소속 및 성명"), "단위사업명" 은 아니다
 *   - 구조로: 정보 칸("작성자: 홍길동"·"(단위: 명)"·"작성일 2026. 12. 1."·"문의 450-7114": 이름표로 시작해 값으로 끝나는 칸)이 있고, 바로 아래 줄이
 *     이 줄의 두 배 넘게 찬 머리 꼴(칸이 모두 짧은 글이고 값·정보 칸이 없다)이며 이 줄의 칸 아래가 모두 차 있을 때. 정보 칸 아닌 칸은 제목 하나까지.
 *     머리 칸 안의 괄호 글("희망인원(단위: 명)"·"성명(예: 홍길동)"·"입사일(2026. 1. 1. 기준)")·날짜로 시작하는 열 이름("2026. 12. 24.(목)")은
 *     정보 칸이 아니고, 두 줄 머리의 윗줄은 아랫줄에 빈칸이 있어 걸리지 않는다 */
export function headerRow(grid: string[][]): number {
  const cells = (r: string[]) => r.map((c) => c.trim()).filter(Boolean);
  const DATE = '(?:19|20)\\d{2}\\s*[.\\-/년]\\s*\\d{1,2}\\s*[.\\-/월]\\s*\\d{1,2}\\s*[.일]?';
  const PHONE = '[(（]?[☎\\s]*\\d{2,4}[-)]\\s?\\d{3,4}(?:-\\d{4})?[)）]?';
  // 정보 칸: "이름표: 값"(이름표에 괄호 없음), 통째로 괄호인 "(단위: 명)", 이름표 뒤가 날짜·전화로 끝나는 칸
  // "이름표: 값": 쌍점이 열린 괄호 안에 있지 않을 때("성명(예: 홍길동)" 은 머리 칸, "1) 부서명: 총무과"·"작성자(담당): 홍길동" 은 정보 칸)
  const pair = (c: string) => {
    const m = /^([^:：]{1,15})[:：]\s*\S/.exec(c);
    return !!m && (m[1].match(/[(（]/g)?.length ?? 0) <= (m[1].match(/[)）]/g)?.length ?? 0);
  };
  const noted = (c: string) => pair(c) || /^[(（][^:：()（）]{1,10}[:：][^()（）]*[)）]$/.test(c)
    || new RegExp(`^[가-힣][가-힣\\s]{1,9}(?:${DATE}|${PHONE})$`).test(c);
  // 값 꼴: 숫자·날짜·전화만 든 칸
  const value = (c: string) => /^[\d,.\-:/\s%()]+$/.test(c) || new RegExp(`^(?:${DATE}|${PHONE})$`).test(c);
  const headLike = (r: string[]) => cells(r).length >= 2 && cells(r).every((c) => c.length <= 30 && !value(c) && !noted(c));
  // "이름: 값" 칸으로만 된 줄. 쌍점이 괄호 안에만 있는 머리 칸("성명(예: 홍길동)")은 아니다
  // 설문 문항에 번호를 붙인 줄("문1: 만족도 | 문2: 건의사항"·"Q1: … | Q2: …"·"문항 1: … | 문항 2: …")은 설문 결과의 머리 줄이다:
  // 정보 줄로 보아 건너뛰고 첫 응답 줄을 열 이름으로 읽었다. 이름표가 문·문항·질문·설문·Q 일 때만이다: 번호만 보았더니 머리 줄 위의
  // 정보 줄 "담당1: 홍길동 | 담당2: 김가온"·"붙임1: … | 붙임2: …"·"문의1: 450-7114 | 문의2: …" 이 열 이름이 됐다
  const numbered = (r: string[]) => {
    const labels = cells(r).map((c) => /^(문|문항|질문|설문|[Qq])\s*(\d{1,3})\s*[:：]/.exec(c));
    return labels.length >= 2 && labels.every((m) => !!m) && new Set(labels.map((m) => m![2])).size === labels.length;
  };
  const info = (r: string[]) => !numbered(r) && cells(r).every((c) => pair(c) || /^[(（][^:：()（）]{1,10}[:：][^()（）]*[)）]$/.test(c));
  // 단위·작성일·기준일을 적은 칸. 낱말만 든 칸("단위"·"작성일": 열 이름)과 "단위사업명" 은 아니다
  const KEY = /단위(?![가-힣]{2})|작성일|기준일|조사일|작성\s*기준/;
  const keyed = (c: string) => KEY.test(c) && !/^(?:단위|작성일|기준일|조사일|작성\s*기준)$/.test(c);
  const titleRow = (r: string[], next?: string[]) => cells(r).length <= 2 && !!next && cells(next).length >= cells(r).length
    && cells(r).some(keyed)
    && cells(r).every((c) => keyed(c) || /\d{4}\s*[.년]/.test(c) || c.length >= 8);
  const above = (r: string[], next?: string[]) => {
    if (!next || !cells(r).some(noted) || !headLike(next) || r.some((c, i) => c.trim() && !(next[i] ?? '').trim())) return false;
    // 정보 줄은 성기다: 아래 머리 줄이 이 줄의 두 배 넘게 차 있을 때만, 정보 칸 아닌 칸은 제목 하나까지
    // (쌍점 든 머리 칸이 있는 머리 줄 "신청자 성명 | 비고: 특이사항" 아래의 글자뿐인 자료 줄과 가를 수 없어서)
    return cells(next).length >= cells(r).length * 2 && cells(r).filter((c) => !noted(c)).length <= 1;
  };
  return grid.findIndex((r, i) => {
    if (cells(r).length < 2) return false;
    const next = grid.slice(i + 1).find((x) => cells(x).length > 0);
    return !info(r) && !titleRow(r, grid[i + 1]) && !above(r, next);
  });
}

/** 연번만 든 줄인가: 연번·번호를 미리 적어 둔 명단 서식(1~30번)의 안 채운 줄. 열 이름이 연번·번호·순번·No 인 칸에만 글이 있다.
 *  사람 줄로 읽으면 문서 수합 결과에 연번만 든 줄이 부서마다 쌓여 빈칸으로 세어지고, 명부 여러 장 만들기는 연번만 적힌 문서를 만들었다 */
export function onlySerial(names: string[], row: string[]): boolean {
  const serial = (c: number) => /^(연번|번호|순번|no\.?)$/i.test((names[c] ?? '').replace(/\s/g, ''));
  return row.some((c) => c.trim()) && row.every((c, i) => !c.trim() || serial(i));
}

/** 전화번호를 적는 열인가: 열 이름에 전화·연락처·휴대폰·핸드폰·팩스가 들었고, 전화를 세거나 값을 매긴 열("전화 요금"·"팩스 수신 건수")이 아니다 */
export function isPhoneColumn(column: string): boolean {
  const c = column.replace(/\s+/g, '');
  return /(전화|연락처|휴대폰|핸드폰|팩스)/.test(c) && !/(건수|횟수|요금|금액|비용|시간|수량|통화량|\(원\))/.test(c);
}

/** 전화 열의 숫자 칸: 엑셀은 숫자 칸의 앞 0 을 저장하지 않는다(010-1234-5678 로 보이게 표시 형식을 준 칸도 값은 1012345678).
 *  명부 여러 장 만들기(template formatCell)·외부 AI 가리기(redact rules)와 같은 규칙으로 0 을 붙여 전화 모양으로: 열 이름이
 *  전화·연락처·휴대폰·핸드폰·팩스이고 8자리는 서울(02)만. 전화를 세거나 값을 매긴 열(건수·요금)과 다른 꼴의 값은 그대로 */
export function phoneNoZero(column: string, v: string): string {
  if (!isPhoneColumn(column)) return v;
  return /^(?:2\d{7,8}|[13-7]\d{8,9})$/.test(v.trim()) ? formatFillValue(`0${v.trim()}`, 'phone') : v;
}

export function tableMerges(t: IRTable): Sheet['merges'] {
  const out: NonNullable<Sheet['merges']> = [];
  t.cells.forEach((row, r) => row.forEach((cell, c) => {
    if (cell && (cell.rowSpan > 1 || cell.colSpan > 1)) out.push({ r, c, rs: Math.max(1, cell.rowSpan), cs: Math.max(1, cell.colSpan) });
  }));
  return out;
}

/** 작업자 일: 한글·엑셀·워드 문서의 표 (쪽·분류만 돌려준다. 그림 자르기는 하지 않는다) */
registerJob('tables', async ({ buf }: { buf: Uint8Array }) =>
  (await extractTables(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), { policy: 'none' }))
    .map((t) => ({ page: t.page, table: t.table, kind: t.classification.kind })));

/** CSV 표 뽑기 상한: 파일 크기는 읽기 전에, 칸 수는 표를 만들기 전에 본다. 표·칸 글 격자·엑셀 시트 XML 을 엔진 메모리에 한꺼번에
 *  들어 칸 하나에 약 0.8KB 다(실측: 칸 230만 개 엑셀이 RSS 2GB·10.7초, 400만 개는 3GB 를 넘음) */
export const MAX_CSV_BYTES = 32 * 1024 * 1024;
export const MAX_CSV_CELLS = 1_000_000;
/** 엑셀 한 시트 한도 */
const XLSX_ROWS = 1_048_576;
const XLSX_COLS = 16_384;
const num = (n: number) => n.toLocaleString('ko-KR');

/** CSV → 표 하나 (쉼표·탭·세미콜론, UTF-8·CP949·UTF-16, 따옴표 안 줄바꿈). 빈 줄은 뺀다(글 보기의 CSV 표와 같다) */
function csvTable(buf: Buffer, name: string, format: string): IRTable | null {
  const text = decodeText(buf);
  const grid = parseCsv(text, csvDelimiter(text)).filter((r) => r.some((c) => c.trim()));
  if (!grid.length) return null;
  // 펼쳐 넘기면(Math.max(...)) 약 12.5만 줄 넘는 CSV 에서 RangeError
  const cols = grid.reduce((m, r) => Math.max(m, r.length), 0);
  if (format === 'xlsx' && (grid.length > XLSX_ROWS || cols > XLSX_COLS)) {
    throw new Error(`${name}: ${num(grid.length)}행 ${num(cols)}열이라 엑셀 한 시트에 넣을 수 있는 ${num(XLSX_ROWS)}행·${num(XLSX_COLS)}열을 넘습니다. 저장 형식을 CSV 나 글(마크다운)로 고르거나 파일을 나눠 넣으세요.`);
  }
  if (grid.length * cols > MAX_CSV_CELLS) {
    throw new Error(`${name}: 칸이 ${num(grid.length * cols)}개라 표로 뽑을 수 있는 ${num(MAX_CSV_CELLS)}칸을 넘습니다. 파일을 나눠 넣으세요.`);
  }
  const cells = grid.map((r) => Array.from({ length: cols }, (_, i) => ({ text: r[i] ?? '', colSpan: 1, rowSpan: 1 })));
  return { rows: grid.length, cols, cells, hasHeader: grid.length > 1 };
}

export async function tablesExtract(
  p: { path: string; format: 'xlsx' | 'csv' | 'md'; pages?: string; only_data?: boolean; output_path?: string; allow_empty?: boolean },
  signal?: AbortSignal,
): Promise<TablesResult> {
  assertPageSpec(p.pages);
  sendProgress({ current: 0, total: 2, message: '표 찾는 중' });
  const csv = formatOf(p.path) === 'csv';
  if (csv) {
    const size = (await stat(p.path)).size;
    if (size > MAX_CSV_BYTES) throw new Error(`CSV 파일이 너무 큽니다(${(size / 1048576).toFixed(0)}MB, ${MAX_CSV_BYTES / 1048576}MB까지). 파일을 나눠 넣으세요.`);
  }
  const buf = await readFile(p.path);
  const pdf = buf.subarray(0, 5).toString('latin1') === '%PDF-';
  let found: Array<{ page: number; table: IRTable; kind?: string }>;
  if (csv) {
    // CSV 는 쪽이 없는 자료표 하나 (kordoc 은 CSV 를 읽지 않는다: "지원하지 않는 파일 형식")
    const table = csvTable(buf, basename(p.path), p.format);
    found = table ? [{ page: 0, table, kind: 'semantic-table' }] : [];
  } else if (pdf) {
    // PDF 는 다른 변환과 같은 읽기 경로: 큰 문서는 작업자 스레드에서(엔진이 멈추지 않고 멈추기가 먹는다), 적은 쪽만 읽는다.
    // kordoc extractTables 는 문서 전체를 주 스레드에서 읽어 156쪽 PDF 의 3쪽 표 하나에 118초·1.9GB 를 썼다(쪽 범위 무시)
    const parsed = await parseBytes(buf, { filePath: p.path, classifyTables: true, layoutTables: 'keep', ...(p.pages?.trim() ? { pages: kordocPages(p.pages) } : {}) },
      (current, total) => sendProgress({ current, total, message: '표 찾는 중' }), signal);
    signal?.throwIfAborted();
    if (!parsed.success) throw new Error(`문서를 읽지 못했습니다: ${parsed.error}`);
    found = collectTableBlocks(parsed.blocks).flatMap((b) => (b.table ? [{ page: b.pageNumber ?? 1, table: b.table, kind: b.table.classification?.kind }] : []));
  } else {
    // 한글·워드 문서의 쪽 번호는 조판(렌더)해야 맞다: 읽기만 하면 구역·쪽 나누기만 세어 482쪽 문서가 12쪽으로 나왔다.
    // kordoc extractTables 는 멈춤 신호를 받지 않고 문서 통째로 돈다(40,000행 엑셀 하나에 엔진 주 스레드가 72초 멈췄다):
    // 작업자에서 돌려 엔진이 계속 요청을 받게 하고, 멈추면 작업자를 끝낸다
    found = await runJob<typeof found>('tables', { buf: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) }, { signal }).result;
    signal?.throwIfAborted();
  }
  // "5-"(끝까지)는 표가 나온 가장 뒤 쪽까지
  const pages = new Set(parsePageSpec(p.pages, found.reduce((m, t) => Math.max(m, t.page ?? 0), 0) || undefined));
  const picked = found
    .map((t) => ({ ...t, kind: (t.kind && KIND[t.kind]) || 'uncertain' }))
    // 쪽을 적었으면 그 쪽만: 적은 쪽이 표가 나온 쪽보다 뒤라 목록이 비어도 "제한 없음"으로 읽지 않는다
    .filter((t) => (csv || !p.pages?.trim() || pages.has(t.page)) && (!p.only_data || t.kind === 'data'));
  if (!picked.length) {
    if (p.allow_empty) return { tables: [] };
    throw new Error(p.only_data && found.length ? '자료표가 없습니다. "자료가 든 표만"을 끄고 다시 시도하세요.' : '문서에서 표를 찾지 못했습니다.');
  }

  sendProgress({ current: 1, total: 2, message: `표 ${picked.length}개 저장 중` });
  const title = (t: (typeof picked)[number], n: number) => `표 ${n + 1}${t.page ? ` (${t.page}쪽, ${KIND_LABEL[t.kind]})` : ` (${KIND_LABEL[t.kind]})`}`;
  let data: Buffer | string;
  if (p.format === 'xlsx') {
    data = await buildXlsx(picked.map((t, n) => ({
      name: `표${n + 1}${t.page ? `_${t.page}쪽` : ''}`,
      rows: tableGrid(t.table, csv),
      merges: tableMerges(t.table),
      header: t.table.hasHeader && t.kind === 'data',
    })));
  } else if (p.format === 'csv') {
    const rows: string[][] = [];
    picked.forEach((t, n) => {
      if (picked.length > 1) {
        if (n) rows.push([]);
        rows.push([`[${title(t, n)}]`]);
      }
      // 펼쳐 넣으면(push(...)) 약 12.5만 줄 넘는 표에서 RangeError
      for (const row of tableGrid(t.table, csv)) rows.push(row);
    });
    data = toCsv(rows);
  } else {
    data = picked.map((t, n) => `## ${title(t, n)}\n\n${blocksToMarkdown([{ type: 'table', table: t.table }]).trim()}\n`).join('\n');
  }
  // 이름은 빈 파일로 먼저 잡는다: 고르기만 하면 같은 이름을 고른 다른 작업(다른 창·MCP 엔진)과 겹칠 때 뒤 작업이 앞 결과를 덮었다
  const outPath = outputFile({ output_path: p.output_path, source: p.path, name: `${stemOf(p.path)}_표.${p.format}`, claim: true });
  await writeClaimed(outPath, data);
  sendProgress({ current: 2, total: 2, message: `표 ${picked.length}개 저장함` });

  return {
    // 번호는 저장한 파일의 시트·제목 번호(표1·"## 표 1")와 같게 1부터. 걸러지기 전 0부터의 순번이라 첫 표가 "표 0" 이었다
    tables: picked.map((t, n) => ({
      index: n + 1,
      page: t.page || undefined,
      kind: t.kind,
      rows: t.table.rows,
      cols: t.table.cols,
      // 미리보기는 앞 다섯 줄만 격자로 (13만 줄 CSV 표를 미리보기 하나에 통째로 한 번 더 펼쳤다)
      preview: tableGrid({ ...t.table, rows: Math.min(5, t.table.rows) }, csv).map((r) => r.slice(0, 12).map((c) => (c.length > 40 ? `${headOf(c, 40)}…` : c))),
    })),
    output_path: outPath,
  };
}

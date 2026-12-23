/** 문서 수합 (collect_gather·collect_roster) — 부서 제출물 폴더 + 부서 명단 → 엑셀 한 장 + 미제출 부서·독촉 글
 *
 * 1. 엑셀·CSV 제출물: 열 이름 줄(칸이 둘 이상 찬 첫 줄) 아래를 행으로 잇는다. 합계·소계 줄은 뺀다(수합 합계와 겹친다).
 * 2. 한글·워드·PDF: 누름틀·라벨 표 칸(extract/readFormDoc). 문서 절반 이상에 있는 칸을 기준 칸으로 삼고,
 *    기준 칸의 60% 이상을 가진 문서를 같은 서식으로 친다.
 * 3. 서식이 다른 문서는 use_ai 이고 AI 가 연결돼 있으면 기준 칸으로 AI 가 뽑고, 아니면 "따로 봐야 할 문서"로 남긴다.
 * 열 이름은 띄어쓰기·괄호 설명을 지우고 맞춘다(희망 인원(명) = 희망인원). 부서·담당자·연락처는 흔한 다른 이름도 같은 열로 친다.
 */

import { access, constants, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import JSZip from 'jszip';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { BatchItemResult, CollectGatherParams, CollectGatherResult } from '../../types/rpc-contract.js';
import { progressScope, sendProgress } from '../../infra/progress.js';
import { aiStatus } from '../ai/status.js';
import { extractTable } from '../ai/extract.js';
import { parseDoc, readTextFile } from '../converter/index.js';
import { errorText } from '../errors.js';
import { csvDelimiter, parseCsv } from '../excel/csv.js';
import { headerNames, headerRow, onlySerial, phoneNoZero, tableGrid, tableMerges } from '../excel/index.js';
import { buildXlsx } from '../excel/xlsx.js';
import { readFormDoc } from '../extract/index.js';
import { writeWithBackup } from '../files/backup.js';
import { formatOf } from '../files/format.js';
import { atomicWriteFile, READ_ONLY } from '../files/io.js';
import { entryText } from '../files/zip-read.js';
import { outputFile, safeFileName, stemOf } from '../output/index.js';
import { buildBook, buildStatus, numberOf, reminderText, type Column, type GatherRow } from './book.js';
import { matchDept, norm, rosterFromFile, rosterFromText } from './dept.js';
import { splitName } from '../versions/index.js';

const EXCEL = new Set(['xlsx', 'xls', 'csv']);
const DEPT_KEY = '부서명';
const SYNONYM: Array<[RegExp, string]> = [
  [/^(부서|부서명|소속|소속부서|과명|팀명|제출부서|부서및팀)$/, DEPT_KEY],
  [/^(담당|담당자|담당자명|작성자)$/, '담당자'],
  [/^(연락처|전화|전화번호|내선|내선번호)$/, '연락처'],
];
/** 사람 칸 이름: 담당자·작성자·성명·이름, 그리고 신청자·신청인·참석자·교육생처럼 그 서식을 낸 사람을 적는 칸.
 *  "신청자"를 몰라 같은 부서 세 사람의 신청서를 한 문서의 판으로 보아 합계 10이 7이었다. "신청 인원"·"신청자 수"는 사람 칸이 아니다 */
const PERSON_LABEL = /담당|작성자|성명|이름|(?:신청|제출|대상|참석|참가|수강|교육|응시|요청|보고|민원|청구|추천|지원|수혜|수상|훈련|면접)(?:자|인|생)(?:명|성명|이름)?$/;
const isPersonLabel = (label: string) => PERSON_LABEL.test(label.replace(/\s|\(.*?\)|（.*?）/g, ''));

/** 표 머리 줄을 칸으로 잘못 읽은 것 (항목 | 내용) */
const HEADER_VALUE = /^(내용|내역|값|기재란|작성란|기재내용)$/;
// "총무과 소계"·"누계" 처럼 이름이 붙은 소계 줄도 (합계 칸과 정확히 같을 때만 빼서 합계가 세 배가 됐다)
const TOTAL_CELL = /^(?:.{0,20}(?:합계|총계|소계|누계|총합계)|계)$/;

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
/** dropped: 자료가 있는데 넣지 않은 시트 이름(머리 줄이 다르거나 총괄·집계 시트), 한글 제출물이면 머리가 다른 명단 표("2번째 표") */
interface ExcelSub { kind: 'excel'; path: string; header: string[]; rows: string[][]; text?: string; dropped?: string[]; droppedTables?: boolean; grid?: { labels: string; head: string; pairs: boolean; doc: DocSub } }

/** 명단의 자료 칸에는 나오지 않는 이름표 낱말: 자료 줄의 홀수째 칸에 있으면 "이름표 | 값 | 이름표 | 값" 서식이다 */
const GRID_LABEL = /^(부서명?|소속|담당자|작성자|성명|이름|직급|직위|연락처|전화번호|주소|생년월일|비고)$/;
const headKey = (h: string[]) => h.map((c) => norm(c)).join('\u0000');
/** 공문 두문 표의 줄 이름 (온나라 결재 문서 본문의 첫 표: 표어 / 로고 그림 | 기관 이름 / 수신 / (경유) / 제목). norm 은 괄호를 뺀다 */
const LETTER_HEAD = /^(?:수신자?|경유|참조|제목)$/;
/** 명단 머리 줄의 끝 칸에만 오는 낱말: "이름표 | 값" 짝 꼴 서식의 첫 줄 끝 칸(값)에는 오지 않는다 */
const LAST_HEAD = /^(?:비고|서명|확인|날인|특이사항)$/;

/** 그림 칸 글: 문서를 읽으면 칸에 든 그림이 "![image](image_007.wmf)" 글로 온다(표 격자는 링크 풀기를 거쳐 "!image (image_007.wmf)",
 *  그림 파일을 못 꺼낸 그림은 "[이미지: image_007.wmf]"). 결재란의 서명 그림이 든 칸("07/15⏎![image](image_002.bmp)")·서명 열·로고 칸이
 *  그 글 그대로 결과 엑셀에 찍혔다(97차 k40: 실제 공문 149개를 하나씩 수합하면 21개). 글이 함께 든 칸은 그림 글만 빼고, 그림뿐인 칸은
 *  "(그림)" 으로 적는다(비우면 서명한 칸이 안 한 칸으로 보이고, 채운 칸이 서명뿐인 서식이 빈 서식으로 빠진다). 그림 글이 없는 칸은 손대지 않는다 */
const PICTURE = /!\[image\]\([^)\n]*\)|!image \(image_\d+\.\w+\)|\[이미지: image_\d+\.\w+\]/g;
const noPictures = (s: string): string => {
  if (!/image/.test(s) || s.search(PICTURE) < 0) return s;
  const rest = s.replace(PICTURE, '').replace(/[ \t]*\n(?=\s*(?:\n|$))/g, '').trim();
  return rest || (s.trim() ? '(그림)' : '');
};
/** 칸 이름·값에서 그림 칸 글을 뺀다. 이름이 그림뿐인 칸은 칸이 아니다 */
const withoutPictures = (fields: Array<{ label: string; value: string }>) => fields.flatMap((f) => {
  const label = noPictures(f.label);
  return label === '(그림)' ? [] : [{ label, value: noPictures(f.value) }];
});

/** 한글 제출물 속 명단형 표(머리 줄 + 자료 줄 둘 이상, 첫 칸이 연번·번호): 엑셀 제출물처럼 줄마다 한 행으로 읽는다.
 *  "이름: 값" 서식으로 읽으면 첫 줄만, 그것도 머리 칸끼리 짝을 지어("연번 → 성명") 엉뚱한 열·값이 나왔다.
 *  머리가 두 줄(희망인원 > 남·여)이면 합친 칸이 덮은 자리가 빈 글이라 머리 이름으로 본다(빈칸으로 보아 명단을 통째로 놓쳤다).
 *  명단 표가 여럿이면 줄이 가장 많은 표와 머리가 같은 표를 문서 차례로 이어 붙이고, 머리가 다른 표는 dropped 로 알린다
 *  (가장 긴 표만 읽어 사업소 명단이 말없이 빠졌다) */
/** labels: 연번·번호 없이 "칸이 찬 자료 줄 둘 이상"만으로 명단이라 본 표의 자료 줄 홀수째 칸 글. 머리 줄 없는 "이름표 | 값 | 이름표 | 값"
 *  서식(부서명 | 총무과 | 담당자 | 김가온)도 그 꼴이라, 수합이 제출물끼리 견주어 가린다: 첫 줄이 열 이름이 되어 결과 엑셀에
 *  "총무과"·"김가온" 열이 생기고 참석 인원 합계가 빠졌다 */
/** pairs: 그 표가 "이름표 | 값" 짝 꼴이다: 첫 줄(열 이름으로 읽은 줄)의 값 자리(둘째·넷째 칸)에 값 꼴(날짜·전화·금액)이 있고 이름표 자리에는 없으며,
 *  표의 이름표 자리 글(첫 줄 포함)이 모두 서로 다르다. 첫 줄이 서식에 인쇄된 값("행사명 | 가온 한마당 | 일시 | 2026. 12. 24.")이면 부서마다 같아서
 *  첫 줄이 다른지로는 가리지 못했다. 날짜가 열 이름인 표("과정 | 2026. 12. 24. | 2026. 12. 25. | 비고")는 이름표 자리에도 값 꼴이 있고,
 *  줄 이름이 인쇄된 명단("과정 | 2026. 12. 24. | 장소 | 비고")은 장소가 줄마다 같으면 이름표 자리 글이 되풀이되고, 값 자리 열이 줄마다 수뿐이라 아니다.
 *  "20명"·"1회" 는 열 이름일 수 있어 값 꼴로 보지 않는다 */
const VALUE_CELL = /^(?:(?:19|20)\d{2}\s*[.\-/년]\s*\d{1,2}\s*[.\-/월]\s*\d{1,2}\b.*|0\d{1,2}[-)]\s?\d{3,4}-\d{4}|\d{1,3}(?:,\d{3})+\s*원)$/;
function listTable(tables: Awaited<ReturnType<typeof readFormDoc>>['tables']): { header: string[]; rows: string[][]; dropped?: string[]; labels?: string; pairs?: boolean } | null {
  const found: Array<{ header: string[]; rows: string[][]; at: number; labels?: string; pairs?: boolean }> = [];
  tables.forEach((t, at) => {
    const grid = tableGrid(t);
    const merges = tableMerges(t) ?? [];
    const head = grid.length >= 2 ? headerNames(grid, merges, 0) : null;
    if (!head || grid.length < head.depth + 1 || head.names.length < 3 || head.names.some((c) => !c)) return;
    const data = grid.slice(head.depth).filter((r) => r.some((c) => c.trim()));
    // 첫 머리 칸이 연번·번호면 자료가 한 줄이어도 명단(한 명만 낸 부서), 아니면 첫 칸이 번호인 자료 줄이 둘 이상일 때만
    const headed = /^(연번|번호|순번|no\.?)$/i.test(norm(head.names[0]));
    const numbered = data.length >= 2 && data.every((r) => /^\d{1,4}\.?$/.test((r[0] ?? '').trim()));
    // 연번 없는 명단(성명|직급|희망과정|인원)도: 머리 줄 하나에 자료 줄이 둘 이상이고 칸이 다 차 있으면 명단이다.
    // "이름: 값" 짝으로 읽어 5명이 2줄로 줄고 열이 한 칸씩 밀렸다 (짝 읽기는 2열 표와 누름틀에만)
    const listy = data.length >= 2 && !head.names.some((c) => /[:：]/.test(c)) && data.filter((r) => r.filter((c) => c.trim()).length >= Math.ceil(head.names.length / 2)).length >= 2;
    if (!data.length || !(headed || numbered || listy)) return;
    const weak = !(headed || numbered);
    const odd = (r: string[]) => r.filter((_, i) => i % 2 === 0).map((c) => norm(c));
    // 자료 줄의 이름표 자리에 "연락처"·"비고" 같은 이름표 낱말이 있으면 명단이 아니다 (한 부서만 낸 서식도 가린다)
    if (weak && data.some((r) => odd(r).some((c) => GRID_LABEL.test(c)))) return;
    // 공문 두문 표(표어·로고·기관 이름 줄 아래 "수신 | …"·"(경유)"·"제목 | …")는 명단이 아니다: 기관 이름 줄이 열 이름이 되고 수신·경유·제목이
    // 세 줄로 들어갔다. 자료 줄이 모두 수신·경유·참조·제목 줄이고, 수신 줄과 제목 줄이 다 있으며, 값이 둘째 칸에만 있을 때만이다:
    // 줄 이름만 보았더니 수발신 대장("구분 | 문서번호 | 제목 | 일자" 아래 수신·발신)·공문 점검표(수신·제목·붙임 줄)가 한 줄로 읽혔다
    if (weak && data.every((r) => LETTER_HEAD.test(norm(r[0] ?? '')) && r.slice(2).every((c) => !c.trim()))
      && data.some((r) => /^수신/.test(norm(r[0] ?? ''))) && data.some((r) => norm(r[0] ?? '') === '제목')) return;
    const first = head.names.map((c) => c.trim());
    const names = [first, ...data].flatMap((r) => r.filter((_, i) => i % 2 === 0).map((c) => norm(c))).filter(Boolean);
    // 값 자리 열의 자료가 줄마다 같은 단위의 수면(날짜 열 아래의 인원 "3"·"2", "3명"·"2명". 빈칸·"-" 는 안 적은 칸) 그 열은 명단의 열이다.
    // 짝 꼴 서식의 값 자리는 줄마다 다른 것이 온다("3명"·"1,200,000원")
    const counted = first.some((_, i) => {
      if (i % 2 === 0) return false;
      const col = data.map((r) => (r[i] ?? '').trim()).filter((c) => c && c !== '-');
      const units = col.map((c) => /^\d[\d,]*\s*([가-힣%]{0,2})$/.exec(c)?.[1]);
      return col.length >= 1 && data.length >= 2 && units.every((u) => u !== undefined && u === units[0]);
    });
    // 첫 줄의 끝 칸이 "비고"·"서명" 이면 그 줄은 열 이름 줄이다: 날짜 하나가 열 이름인 참석 명단("성명 | 2026. 12. 24. | 소속 | 비고",
    // 이름·소속이 인쇄되고 날짜 열에 참석·불참을 적는 표)을 짝 꼴로 읽어 사람 이름이 열 이름이 됐다. 값 자리의 다른 이름표 낱말(주소·연락처·직급)은
    // 보지 않는다: 짝 꼴 서식의 값일 수 있다("변경 항목 | 연락처 | 변경일 | 2026. 12. 24.")
    const pairs = first.length % 2 === 0 && first.some((c, i) => i % 2 === 1 && VALUE_CELL.test(c)) && !first.some((c, i) => i % 2 === 0 && VALUE_CELL.test(c))
      && !LAST_HEAD.test(norm(first[first.length - 1])) && new Set(names).size === names.length && !counted;
    try { found.push({ ...sheetRows(grid, merges), at, ...(weak ? { labels: data.map((r) => odd(r).join('|')).join('\n'), pairs } : {}) }); } catch { /* 머리를 못 정한 표는 명단으로 보지 않는다 */ }
  });
  if (!found.length) return null;
  const key = (h: string[]) => h.map((c) => norm(c)).join('\u0000');
  const main = found.reduce((b, x) => (x.rows.length > b.rows.length ? x : b));
  const same = found.filter((x) => key(x.header) === key(main.header));
  const dropped = found.filter((x) => key(x.header) !== key(main.header) && x.rows.length).map((x) => `${x.at + 1}번째 표`);
  return { header: main.header, rows: same.flatMap((x) => x.rows), ...(dropped.length ? { dropped } : {}), ...(main.labels ? { labels: main.labels, pairs: !!main.pairs } : {}) };
}

/** 서식 문서의 칸. 표 머리 줄을 칸으로 읽은 것(항목 | 내용)과, 4열 서식에서 값 칸과 그 옆 이름표 칸을 짝으로 읽은 것("총무과 → 담당자":
 *  이름이 앞 칸의 값이고 값이 뒤 칸의 이름)은 칸이 아니다 */
function formFields(fields: Array<{ label: string; value: string }>): Array<{ label: string; value: string }> {
  return fields.filter((f, i) => !HEADER_VALUE.test(norm(f.value))
    && !(f.value.trim() && norm(fields[i - 1]?.value ?? '') === norm(f.label) && norm(fields[i + 1]?.label ?? '') === norm(f.value)));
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
/** 다른 시트를 더한 총괄·집계 시트 */
const SUMMARY_SHEET = /총괄|집계|합계|요약|summary|total/i;

/** 칸 격자 → 머리(열 이름)·자료 줄 */
function sheetRows(grid: string[][], merges: NonNullable<ReturnType<typeof tableMerges>>): { header: string[]; rows: string[][] } {
  const filled = (r: string[]) => r.filter((c) => c.trim()).length;
  // 머리 줄 위의 정보 줄("부서명: 총무과 | 작성자: 홍길동"·"제목 | (단위: 명)"·"제목 | 작성자: 홍길동")은 건너뛴다: 그 줄을 열 이름으로 읽어 부서마다 열이
  // 갈리고 진짜 머리 줄은 자료 줄로 들어갔다. 명부 읽기와 같은 머리 줄 찾기(excel headerRow)
  const hi = headerRow(grid);
  if (hi < 0) throw new Error('엑셀에 열 이름 줄이 없습니다. 첫 줄에 열 이름을 적어 주세요.');
  // 머리가 두 줄이면(희망인원 > 남·여) 아랫줄을 열 이름으로: 한 줄로만 보면 "남 | 여" 줄이 부서마다 자료 줄로 들어갔다
  const head = headerNames(grid, merges, hi);
  if (!head) throw new Error('엑셀 머리 줄이 세 줄 이상으로 합쳐져 있어 어느 열이 무엇인지 정하지 못했습니다. 머리 칸 합치기를 풀고 첫 줄에 열 이름을 한 줄로 적어 주세요.');
  const header = head.names.map((c, i) => c || `열${i + 1}`);
  // 세로로 합친 자료 칸(부서 칸 등)은 아래 줄에도 그 값: 빈칸으로 남아 아래 줄 부서를 엉뚱하게 짐작했다
  const from = hi + head.depth;
  const body = grid.map((r) => [...r]);
  // 숫자 칸은 채우지 않는다: 부서 3명을 세로로 합친 "신청 인원 3" 을 세 줄에 다 적어 합계가 몇 배가 됐다
  for (const m of merges) {
    if (m.r < from || m.rs < 2 || numberOf(body[m.r]?.[m.c] ?? '') !== null) continue;
    for (let rr = m.r + 1; rr < Math.min(body.length, m.r + m.rs); rr++) if (!(body[rr][m.c] ?? '').trim()) body[rr][m.c] = body[m.r][m.c] ?? '';
  }
  // 연번만 미리 적어 둔 안 채운 줄은 자료가 아니다 (그런 줄뿐이면 자료 줄 없는 빈 서식)
  const rows = body.slice(from).filter((r) => filled(r) > 0 && !r.some((c) => TOTAL_CELL.test(norm(c))) && !onlySerial(header, r));
  return { header, rows };
}

async function readExcel(path: string, signal: AbortSignal): Promise<{ header: string[]; rows: string[][]; dropped?: string[] }> {
  // 탭·세미콜론으로 나눈 CSV(엑셀 "유니코드 텍스트" 등)도: 쉼표로만 읽어 첫 자료 줄이 열 이름이 되고 그 부서가 빠졌다
  if (formatOf(path) === 'csv') { const text = await readTextFile(path); return sheetRows(parseCsv(text, csvDelimiter(text)), []); }
  // 백분율 서식 칸은 엑셀 화면 그대로 ("85.5%"): 원래 값으로 옮기면 집행률 85.5% 가 0.855 로 들어갔다
  const r = await parseDoc(path, { images: false, ocr: 'off', signal, xlsxPercent: true });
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
  // 작성 예시·요령 시트와 총괄·집계 시트(다른 시트를 더한 것: 함께 더해 합계가 두 배가 됐다)는 건너뛴다 (그런 시트뿐이면 첫 시트)
  const use = sheets.filter((x) => !GUIDE_SHEET.test(x.name) && !SUMMARY_SHEET.test(x.name));
  const picked = use.length ? use : sheets.slice(0, 1);
  // 첫 시트가 드롭다운용 코드 목록이면 진짜 제출 시트를 버렸다 → 부서 열·숫자 칸이 있는 시트를 기준으로
  const read = picked.map((x) => { try { return sheetRows(tableGrid(x.t), tableMerges(x.t) ?? []); } catch { return null; } });
  const score = (s: { header: string[]; rows: string[][] } | null) => !s ? -1
    : (s.header.some((h) => colKey(h) === DEPT_KEY) ? 2 : 0) + (s.rows.some((r) => r.some((c) => /^\d[\d,]*(?:\.\d+)?$/.test(c.trim()))) ? 1 : 0);
  const bestAt = read.map(score).reduce((b, v, i, a) => (v > a[b] ? i : b), 0);
  if (!read[bestAt]) throw new Error('엑셀 시트에서 열 이름 줄을 찾지 못했습니다. 첫 줄에 열 이름을 적어 주세요.');
  const first = read[bestAt]!;
  // 머리 줄이 같은 시트는 이어 붙인다 (머리가 다른 시트는 다른 자료라 섞지 않는다)
  const key = (h: string[]) => h.map((c) => norm(c)).join('\u0000');
  // 넣지 않은 시트는 이름을 돌려 확인 사항에 적는다 (코드 목록·머리가 다른 시트를 말없이 버려 그 자료가 사라진 줄 몰랐다)
  const dropped: string[] = sheets.filter((x) => SUMMARY_SHEET.test(x.name) && use.length).map((x) => x.name);
  read.forEach((more, i) => {
    if (i === bestAt || !more) return;
    if (key(more.header) === key(first.header)) for (const r of more.rows) first.rows.push(r);
    else if (more.rows.length) dropped.push(picked[i].name || `${i + 1}번째 시트`);
  });
  return dropped.length ? { ...first, dropped } : first;
}

export async function collectRoster(p: { text?: string; path?: string }, signal?: AbortSignal): Promise<{ names: string[] }> {
  const names = p.path ? await rosterFromFile(p.path, signal) : rosterFromText(p.text ?? '');
  if (!names.length) throw new Error(p.path ? '명단 파일에서 부서 이름을 찾지 못했습니다. 첫 열이나 "부서" 열에 부서 이름을 한 줄에 하나씩 적어 주세요.' : '부서 이름을 한 줄에 하나씩 적어 주세요.');
  return { names };
}

const droppedNote = (names: string[], tables?: boolean) => tables
  ? `넣지 않은 표: ${names.map((n) => `"${n}"`).join(', ')} (위 명단과 머리 줄이 다른 표)`
  : `넣지 않은 시트: ${names.map((n) => `"${n}"`).join(', ')} (머리 줄이 다르거나 총괄 시트)`;

/** 앞 결과로 다시 만들기(output_path)가 쓰지 못했을 때: "다른 이름으로 저장"·"설정 › 저장 위치" 안내는 이 일에서 할 수 없다 */
function againError(err: unknown, overwrite: boolean): unknown {
  const e = err as NodeJS.ErrnoException;
  const msg = err instanceof Error ? err.message : String(err);
  const locked = e?.code === 'EBUSY' || ((e?.code === 'EPERM' || e?.code === 'EACCES') && (e.syscall === 'rename' || e.syscall === 'unlink'));
  const why = msg === READ_ONLY ? '읽기 전용 파일입니다'
    : /백업\(\.bak\)/.test(msg) ? '덮기 전 백업을 만들지 못했습니다'
      : e?.code === 'ENOSPC' ? '디스크 공간이 모자랍니다'
        : locked ? '엑셀 등 다른 프로그램에서 열려 있습니다'
          : e?.code === 'EPERM' || e?.code === 'EACCES' || e?.code === 'EROFS' ? '그 폴더에 쓸 권한이 없습니다' : '';
  if (!why) return err;
  return new Error(overwrite
    ? `앞 결과 엑셀을 바꾸지 못했습니다: ${why}. 엑셀을 닫거나 읽기 전용을 끈 뒤 다시 하거나, "새 파일로 만들기"를 누르세요.`
    : `앞 결과가 있는 폴더에 새 엑셀을 만들지 못했습니다: ${why}. 저장할 폴더를 골라 새로 모으세요.`);
}

/** 이름의 판 표시 순위 (최최종 > 최종·확정·완료 > 수정·변경·보완 > 날짜·번호 > 없음) */
function versionRank(markers: string[]): number {
  let r = 0;
  for (const m of markers) {
    const t = m.toLowerCase();
    r = Math.max(r, /최최종/.test(t) ? 4 : /최종|확정|완료|final/.test(t) ? 3 : /수정|변경|보완|교정|rev/.test(t) ? 2 : 1);
  }
  return r;
}

/** 이름에 적힌 판 차례 (순위가 같은 판끼리): 수정2 > 수정, v3 > v2(v1.10 > v1.9), 날짜가 늦은 것. 둘 다 같은 종류의 표시가 있을 때만 견준다.
 *  번호만 붙은 이름((2)·_2)은 내려받기 번호일 수 있어 보지 않는다. 양수면 a 가 뒤 판 */
function nameOrder(a: string[], b: string[]): number {
  const word = (ms: string[]) => { const m = ms.find((x) => /[가-힣]|final|draft|copy|rev|ver/i.test(x)); return m ? Number(/(\d+)$/.exec(m)?.[1] ?? 1) : null; };
  const ver = (ms: string[]) => /^v\s*(\d+(?:\.\d+)*)$/i.exec(ms.find((x) => /^v\s*\d/i.test(x)) ?? '')?.[1].split('.').map(Number) ?? null;
  const date = (ms: string[]) => { const m = ms.find((x) => /^\d[\d.\-_]{4,}\d$/.test(x)); return m ? Number(m.replace(/\D/g, '').slice(-6)) : null; };
  const [wa, wb] = [word(a), word(b)];
  if (wa !== null && wb !== null && wa !== wb) return wa - wb;
  const [va, vb] = [ver(a), ver(b)];
  if (va && vb) for (let i = 0; i < Math.max(va.length, vb.length); i++) if ((va[i] ?? 0) !== (vb[i] ?? 0)) return (va[i] ?? 0) - (vb[i] ?? 0);
  const [da, db] = [date(a), date(b)];
  return da !== null && db !== null ? da - db : 0;
}

const mostCommon = (xs: string[]) => {
  const n = new Map<string, number>();
  for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
};

/** 앞서 앱이 만든 수합 결과인가 — 이름만 보면 부서가 팀별 자료를 모아 "…_총무과_수합.xlsx" 로 낸 제출물까지 말없이 빠졌다.
 *  앱이 쓴 수합 엑셀은 '수합'·'제출 현황' 두 시트다(book.ts) */
// 이름은 보지 않는다: "…_수합_최종.xlsx"·"… - 복사본.xlsx" 로 바꿔 둔 앞 결과가 제출물로 다시 들어가 합계가 두 배가 됐다
async function isOwnOutput(path: string): Promise<boolean> {
  if (formatOf(path) !== 'xlsx') return false;
  try {
    const zip = await JSZip.loadAsync(await readFile(path));
    const wb = (await entryText(zip, 'xl/workbook.xml')) ?? '';
    const names = [...wb.matchAll(/<(?:\w+:)?sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => m[1]);
    return names.length === 2 && names[0] === '수합' && names[1] === '제출 현황';
  } catch {
    return false;
  }
}

/** 제출 파일 → 든 폴더 이름 (넣은 파일들의 공통 위 폴더 아래만, 가까운 것부터). 공통 위 폴더는 보지 않는다:
 *  모든 파일이 "총무과 수합자료" 폴더에 들었으면 이름에 부서가 없는 파일이 다 총무과로 잡힌다 */
function folderNames(paths: string[]): (path: string) => string[] {
  const parts = (x: string) => resolve(dirname(x)).split(sep);
  const first = paths.length ? parts(paths[0]) : [];
  let n = first.length;
  for (const x of paths) {
    const d = parts(x);
    let i = 0;
    while (i < n && i < d.length && d[i] === first[i]) i++;
    n = i;
  }
  return (path) => parts(path).slice(n).filter(Boolean).reverse();
}

export async function collectGather(p: CollectGatherParams, signal: AbortSignal): Promise<CollectGatherResult> {
  const own = new Set<string>();
  for (const x of p.paths) if (await isOwnOutput(x)) own.add(x);
  p = { ...p, paths: p.paths.filter((x) => !own.has(x)) };
  if (!p.paths.length) throw new Error(own.size ? '넣은 파일이 모두 앞서 만든 수합 결과입니다. 부서가 낸 제출 파일을 넣으세요.' : '수합할 제출 파일을 넣으세요.');
  const roster = rosterFromText((p.roster ?? []).join('\n'));
  const total = p.paths.length + 1;
  const foldersOf = folderNames(p.paths);
  // 제출 파일 칸: 이름이 같은 파일(부서 폴더마다 받은 교육대상자명단.csv)은 공통 위 폴더부터의 경로로. 이름만 적으면 어느 부서 것인지 가리지 못했다
  const names = new Map<string, number>();
  for (const x of p.paths) names.set(basename(x), (names.get(basename(x)) ?? 0) + 1);
  const shown = (x: string) => ((names.get(basename(x)) ?? 0) > 1 ? [...foldersOf(x).reverse(), basename(x)].join(sep) : basename(x));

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
        const doc: DocSub = { kind: 'doc', path, fields: withoutPictures(formFields(d.fields)), text: d.markdown, title: docTitle(d.markdown) };
        if (list) {
          // 위 정보 표의 부서·담당자·연락처 칸은 명단 줄마다 붙인다 (명단 표만 읽어 그 칸이 빠졌다)
          // 부서 칸은 붙이지 않는다(수합이 맞춘 부서 열과 겹친다)
          const extra = withoutPictures(d.fields).filter((f) => ['담당자', '연락처'].includes(colKey(f.label)) && f.value.trim() && !list.header.some((h) => colKey(h) === colKey(f.label)));
          subs.push({ kind: 'excel', path, header: [...list.header, ...extra.map((f) => f.label)], rows: list.rows.map((r) => [...r.map(noPictures), ...extra.map((f) => f.value)]), text: d.markdown, ...(list.dropped ? { dropped: list.dropped, droppedTables: true } : {}), ...(list.labels ? { grid: { labels: list.labels, head: headKey(list.header), pairs: !!list.pairs, doc } } : {}) });
        } else subs.push(doc);
      }
      // 파일마다 알린다: 화면은 끝날 때까지 모든 파일을 "하는 중"으로 두었다
      sendProgress({ current: i + 1, total, message: `${basename(path)} 읽음 (${i + 1}/${p.paths.length})`, item: { path, ok: true } });
    } catch (err) {
      if (signal.aborted) throw err;
      failed.push({ path, ok: false, error: errorText(err) });
      sendProgress({ current: i + 1, total, message: `${basename(path)} 읽지 못함`, item: failed[failed.length - 1] });
    }
  }
  if (!subs.length) {
    // 하나도 못 읽었으면 빈 엑셀을 만들지 않는다 ("제출물 0개를 모았습니다"라고 했다)
    throw new Error(`넣은 파일을 하나도 읽지 못했습니다. ${failed[0]?.error ?? ''} 한글·엑셀에서 열리는지 확인하고, 열리면 다른 이름으로 저장해 다시 넣으세요.`.replace(/\s+/g, ' ').trim());
  }
  // "이름표 | 값 | 이름표 | 값" 서식은 자료 줄의 이름표 칸이 제출물마다 같고 첫 줄(열 이름으로 읽은 줄)만 다르다. 진짜 명단은 머리 줄이 같고
  // 자료가 다르다 → 그런 짝이 있는 제출물은 명단이 아니라 한 문서 = 한 줄로 읽는다.
  // 첫 줄이 서식에 인쇄된 값이라 부서마다 같아도, 그 표가 "이름표 | 값" 짝 꼴(pairs: 값 자리에 날짜·전화·금액, 이름표 자리 글이 모두 다름)이면 같다
  const grids = subs.filter((s): s is ExcelSub & { grid: NonNullable<ExcelSub['grid']> } => s.kind === 'excel' && !!s.grid);
  const asDoc = new Set(grids.filter((s) => grids.some((o) => o !== s && o.grid.labels === s.grid.labels && (o.grid.head !== s.grid.head || s.grid.pairs))));
  for (const [i, s] of subs.entries()) if (asDoc.has(s as typeof grids[number])) subs[i] = (s as typeof grids[number]).grid.doc;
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
  const filed: Array<{ file: string; path: string; dept: string; in_roster: boolean; failed?: boolean; separate?: boolean }> = [];
  const separate: CollectGatherResult['separate'] = [];
  // 사람 칸 값은 파일·폴더 이름에서 부서로 짐작하지 않는다("신청서_홍길동" 의 홍길동이 부서가 됐다)
  const docDept = (d: DocSub) => matchDept(roster, {
    path: d.path, values: d.fields.filter((f) => colKey(f.label) === DEPT_KEY).map((f) => f.value), text: d.text, folders: foldersOf(d.path),
    people: d.fields.filter((f) => isPersonLabel(f.label)).map((f) => f.value),
  });
  /** 문서 한 건 = 한 줄인 행 → 그 문서 경로 (같은 부서가 다시 낸 판 가리기) */
  const docRows = new Map<GatherRow, string>();
  /** 행 → 제출 파일 경로 (모은 제출 파일 수를 센다) */
  const rowPath = new Map<GatherRow, string>();
  const pushDoc = (d: DocSub, cells: Map<string, string>, note?: string, skip = false) => {
    const m = docDept(d);
    const row: GatherRow = { file: shown(d.path), dept: m.dept, cells, ...(note ? { note } : {}), ...(skip ? { skip } : {}) };
    rows.push(row);
    docRows.set(row, d.path);
    rowPath.set(row, d.path);
    // 건너뛴 문서는 값을 옮기지 못한 따로 볼 문서다 (그것만 낸 부서는 제출 현황에 "따로 확인")
    filed.push({ file: shown(d.path), path: d.path, ...m, ...(skip ? { separate: true } : {}) });
    return m;
  };
  for (const d of same) {
    const cells = new Map<string, string>();
    for (const [i, k] of docKeys(d).entries()) {
      if (k && colOf.has(k.key) && !cells.get(k.key)) cells.set(k.key, d.fields[i].value);
    }
    // 칸을 하나도 채우지 않고 낸 서식은 제출이 아니다(엑셀의 빈 서식과 같게): "제출, 빈칸 4" 로 적혀 그 부서가 독촉에서 빠졌다
    if (![...cells.values()].some((v) => v.trim())) {
      const m = docDept(d);
      rows.push({ file: shown(d.path), dept: m.dept, cells: new Map(), note: '빈 서식(채운 칸 없음)', skip: true });
      filed.push({ file: shown(d.path), path: d.path, ...m, failed: true });
      separate.push({ path: d.path, dept: m.dept, reason: '칸을 하나도 채우지 않은 빈 서식입니다. 그 부서에 작성한 판을 다시 받으세요.' });
      continue;
    }
    pushDoc(d, cells);
  }
  /** 한 부서만 든 엑셀 제출본 → 그 행들 (같은 부서가 다시 낸 판 가리기) */
  const excelFiles: Array<{ path: string; dept: string; rows: GatherRow[] }> = [];
  for (const x of excels) {
    const file = shown(x.path);
    const mine: GatherRow[] = [];
    const fileM = matchDept(roster, { path: x.path, values: [], text: x.text ?? [x.header, ...x.rows].map((r) => r.join(' ')).join('\n'), folders: foldersOf(x.path) });
    const keys = excelKeys.get(x)!;
    const deptCol = keys.findIndex((k) => k.key === DEPT_KEY);
    const depts = new Map<string, boolean>();
    for (const r of x.rows) {
      const cells = new Map<string, string>();
      // 엑셀·CSV 의 전화 열 숫자 칸은 앞 0 이 빠져 온다(1012345678): 그대로 옮기면 결과 엑셀의 연락처가 없는 번호가 된다
      keys.forEach((k, i) => { if ((r[i] ?? '').trim()) cells.set(k.key, x.text === undefined ? phoneNoZero(x.header[i] ?? '', r[i].trim()) : r[i].trim()); });
      const own = deptCol >= 0 && r[deptCol]?.trim() ? matchDept(roster, { path: '', values: [r[deptCol]], text: '' }) : null;
      const m = own?.in_roster ? own : fileM.dept ? fileM : own ?? fileM;
      const row: GatherRow = { file, dept: m.dept, cells, ...(x.dropped?.length && !mine.length ? { note: droppedNote(x.dropped, x.droppedTables) } : {}) };
      rows.push(row);
      rowPath.set(row, x.path);
      mine.push(row);
      depts.set(m.dept, m.in_roster);
    }
    if (depts.size === 1 && mine[0].dept) excelFiles.push({ path: x.path, dept: mine[0].dept, rows: mine });
    if (!depts.size) {
      // 머리 줄만 있는 빈 서식은 제출이 아니다: "제출, 빈칸 0" 으로 적혀 독촉에서 빠졌다
      rows.push({ file, dept: fileM.dept, cells: new Map(), note: '빈 서식(자료 줄 없음)', skip: true });
      filed.push({ file, path: x.path, dept: fileM.dept, in_roster: fileM.in_roster, failed: true });
      separate.push({ path: x.path, dept: fileM.dept, reason: '자료 줄이 없는 빈 서식입니다. 그 부서에 작성한 판을 다시 받으세요.' });
      continue;
    }
    for (const [dept, in_roster] of depts) filed.push({ file, path: x.path, dept, in_roster });
  }

  let aiCount = 0;
  const required = columns.filter((c) => c.required);
  if (diff.length && p.use_ai && required.length && aiStatus().configured) {
    const step = { current: p.paths.length, total, message: `서식이 다른 문서 ${diff.length}개를 AI로 뽑는 중` };
    sendProgress(step);
    const dir = await mkdtemp(join(tmpdir(), 'kordoc-gather-'));
    try {
      // AI 뽑기의 문서별 진행(0/n → n/n)은 수합 단계 안에서 글로만 덧붙인다: 그대로 내면 진행 막대가 99 → 0 → 100 → 99 로 오갔다
      const r = await progressScope.run(step, () => extractTable({ paths: diff.map((d) => d.path), columns: required.map((c) => c.label), output_path: join(dir, 'ai.csv') }, signal));
      const bad = new Map(r.failed.map((f) => [f.path, f.error ?? '']));
      let j = 0;
      for (const d of diff) {
        if (bad.has(d.path)) {
          const m = pushDoc(d, new Map(), 'AI로 뽑지 못해 따로 확인', true);
          separate.push({ path: d.path, dept: m.dept, reason: `AI로 뽑지 못했습니다: ${bad.get(d.path)}` });
          continue;
        }
        const got = r.rows[j++] ?? {};
        // 가린 꼴(●)이 남았거나 길어서 일부만 읽었으면 그렇게 적는다 ("AI로 뽑음"만으로는 빈칸·● 를 문서 값으로 읽었다)
        const blank = r.blanked?.find((b) => b.path === d.path);
        const notes = [
          blank ? `값을 읽지 못해 비운 칸: ${blank.columns.join(', ')} (원문에서 옮길 것)` : '',
          r.masked?.includes(d.path) ? '가린 개인정보 ● 남음 (원문에서 고칠 것)' : r.partial?.includes(d.path) ? '길어서 일부만 읽음 (빈칸은 원문 확인)' : '',
        ].filter(Boolean);
        const how = notes.length ? `AI로 뽑음, ${notes.join(', ')}` : 'AI로 뽑음 (원문과 대조 필요)';
        pushDoc(d, new Map(required.map((c) => [c.key, (got[c.label] ?? '').trim()])), how);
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
      separate.push({ path: d.path, dept: m.dept, reason: d.fields.length ? '서식이 달라 칸을 맞추지 못했습니다. 그 문서를 열어 값을 직접 옮기거나, AI로 뽑기를 켜고 다시 모으세요.' : '표나 누름틀 칸이 없는 문서입니다(스캔한 문서면 글자를 읽지 않았습니다). 서식에 맞춰 작성한 파일을 다시 받으세요.' });
    }
  }
  for (const f of failed) {
    const m = matchDept(roster, { path: f.path, values: [], text: '', folders: foldersOf(f.path) });
    rows.push({ file: shown(f.path), dept: m.dept, cells: new Map(), note: '읽지 못함', skip: true });
    filed.push({ file: shown(f.path), path: f.path, ...m, failed: true });
  }
  // 같은 부서가 고쳐 다시 낸 문서(…_수정.hwpx)는 가장 늦게 고친 판만 합계에 넣는다. 둘 다 넣으면 그 부서가 합계에 두 번 들어갔다.
  // 같은 부서의 같은 문서인지는 판 표시(수정·최종·(2)·날짜)를 뗀 이름으로 본다: 사람마다 따로 낸 문서(…_홍길동)는 모두 센다.
  // 엑셀 제출본은 한 파일에 여러 줄이 정상이라 파일 단위로, 한 부서만 든 파일만 본다 (여러 부서를 모은 표는 판이 아니다)
  const byDept = new Map<string, Array<{ rows: GatherRow[]; file: string; at: number; mark: number; markers: string[]; excel: boolean }>>();
  // 담당자·작성자 칸 값도 열쇠에 넣는다: 같은 부서 세 사람이 낸 "조사서.hwpx·조사서 (1).hwpx·조사서 (2).hwpx"(내려받기 번호)를
  // 한 문서의 판으로 보아 마지막 것만 셌다(6+3+2 중 2). 사람이 다르면 판이 아니다
  const personKeys = columns.filter((c) => isPersonLabel(c.label)).map((c) => c.key);
  const personOf = (list: GatherRow[]) => personKeys.map((k) => norm(list[0]?.cells.get(k) ?? '')).join('/');
  // 엑셀·명단 파일은 한 파일에 여러 사람이 정상이라 사람 열쇠를 쓰지 않는다: 첫 줄 성명이 바뀐 고친 판(첫 줄에 새 사람)을 다른 사람의
  // 문서로 보아 옛 판과 함께 합계에 넣었다(2명 + 3명 = 7, 맞는 값 5)
  const addVersion = async (dept: string, path: string, list: GatherRow[], byPerson = true) => {
    const at = (await stat(path).catch(() => null))?.mtimeMs ?? 0;
    const { core, markers } = splitName(path);
    const key = `${dept}|${core}|${byPerson ? personOf(list) : ''}`;
    // 번호만 다른 이름(_1·_2·(1))은 판일 수도, 같은 부서 두 팀이 따로 낸 파일일 수도 있다
    const numbered = markers.length > 0 && markers.every((m) => /^\(?\d{1,2}\)?$/.test(m));
    byDept.set(key, [...(byDept.get(key) ?? []), { rows: list, file: shown(path), at, mark: versionRank(markers), markers, excel: !byPerson && (numbered || !markers.length) }]);
  };
  // 부서를 모르는 문서도 사람 칸 값이 있으면 그 사람의 판으로 가린다: 빼면 같은 사람이 고쳐 다시 낸 판(신청서_김가온_수정)이
  // 앞 판과 함께 합계에 들어갔다(3+1 = 4 가 6). 사람도 모르면 누구의 판인지 가릴 수 없어 그대로 센다
  const named = (row: GatherRow) => personKeys.some((k) => norm(row.cells.get(k) ?? ''));
  for (const [row, path] of docRows) if (!row.skip && (row.dept || named(row))) await addVersion(row.dept, path, [row]);
  for (const x of excelFiles) await addVersion(x.dept, x.path, x.rows, false);
  // 이름의 판 표시(최종 > 수정 > 날짜·번호)를 먼저, 같으면 이름에 적힌 차례(v3 > v2, 늦은 날짜, 수정2 > 수정), 그것도 같으면 수정 시각:
  // 고친 판을 먼저 내려받아 시각이 옛 판보다 이르면 옛 판이 합계에 들어갔다. 순위가 같은 v2·v3 는 시각만 보아 v3 를 먼저 받았거나
  // 시각이 같으면(묶음 파일을 푼 것) 넣은 차례대로 v2 의 값이 합계에 들어갔다
  const rowKey = (r: GatherRow) => [...r.cells.values()].map((v) => norm(v)).join('|');
  // 부서를 모르는 개인 문서는 이름만 같은 다른 사람일 수 있다(신청서_김가온·신청서_김가온_수정): 사람을 가리는 칸(생년월일·주민등록번호·사번 등)이
  // 두 글자 넘게 다르면 같은 사람의 고친 판으로 보기 어렵다 → 묶지 않고 둘 다 넣는다. 한 글자 다른 것은 바로잡은 판이다.
  // 연락처·전자우편은 보지 않는다: 고친 판에서 흔히 바뀌고 적는 꼴(지역번호·내선)도 달라져 같은 사람을 둘로 셌다.
  // 부서를 아는 제출물은 판 단위가 부서라 보지 않는다
  const idKeys = columns.map((c) => ({ key: c.key, label: c.label.replace(/\s|\(.*?\)|（.*?）/g, '') }))
    .map((c) => ({ key: c.key, kind: /^(?:생년월일|생일)$/.test(c.label) ? 'birth' as const : /^(?:주민(?:등록)?번호|사번|직번|학번|교번|군번|수험번호|회원번호)$/.test(c.label) ? 'id' as const : null }))
    .filter((c): c is { key: string; kind: 'birth' | 'id' } => c.kind !== null);
  // 견줄 글 (못 읽은 꼴은 빈 글: 견주지 않는다). 생년월일은 연도 두 자리 + 월·일 여섯 자리로("1990. 1. 1."·"1990.01.01(만 36세)"·"90. 1. 1."·
  // "900101"·"900101-1"·엑셀 숫자 칸 315), 연도만·연월만 적은 것("1990년생")은 견주지 않는다. 번호는 숫자만(앞 0 빼고: 엑셀 숫자 칸),
  // alt 는 줄표로 나눈 토막마다 앞 0 을 뺀 꼴("2019-0123" 과 "2019-123" 은 같다)
  const idText = (kind: 'birth' | 'id', v: string): { v: string; alt?: string } => {
    const digits = v.replace(/\D/g, '');
    if (kind === 'birth') {
      const d = /((?:19|20)?\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/.exec(v);
      if (d) return { v: `${d[1].slice(-2)}${d[2].padStart(2, '0')}${d[3].padStart(2, '0')}` };
      if (/^\d{6}(?:\D*\d{1,7})?\D*$/.test(v.trim()) && digits.length !== 8) return { v: digits.slice(0, 6) };
      if (/^(?:19|20)\d{6}$/.test(digits)) return { v: digits.slice(2) };
      return { v: /^\d{1,5}$/.test(v.trim()) ? digits.padStart(6, '0') : '' };
    }
    return { v: digits.replace(/^0+/, ''), alt: v.split(/\D+/).filter(Boolean).map((x) => x.replace(/^0+(?=\d)/, '')).join('-') };
  };
  // 다른 글자 수: 자리마다. 번호는 덜 적거나 뒷자리를 가려 적기도 해서("900101"·"900101-1******") 겹치는 앞부분만 견준다
  const apart = (x: { v: string; alt?: string }, y: { v: string; alt?: string }) => {
    if (x.alt !== undefined && x.alt === y.alt) return 0;
    const n = Math.min(x.v.length, y.v.length);
    return [...x.v.slice(0, n)].filter((ch, i) => ch !== y.v[i]).length;
  };
  type IdRow = { dept: string; cells: Map<string, string> };
  const otherPerson = (a0: IdRow, b0: IdRow): boolean => {
    if (a0.dept || b0.dept) return false;
    return idKeys.map((c) => ({ a: idText(c.kind, a0.cells.get(c.key) ?? ''), b: idText(c.kind, b0.cells.get(c.key) ?? '') })).some((c) => c.a.v && c.b.v && apart(c.a, c.b) >= 2);
  };
  for (const list of byDept.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => b.mark - a.mark || nameOrder(b.markers, a.markers) || b.at - a.at);
    const newest = new Set(list[0].rows.map(rowKey));
    // 넣기로 한 판들 (맨 뒤 판과, 그 판과 다른 사람으로 보이는 문서)과 그 사람의 앞 판들
    // 견줄 값은 따로 떠 둔다: 뺀 판은 아래에서 칸 값을 비운다
    const idRow = (r: GatherRow): IdRow => ({ dept: r.dept, cells: new Map(r.cells) });
    const keptDocs = [{ ...list[0], group: [idRow(list[0].rows[0])] }];
    for (const v of list.slice(1)) {
      // 번호만 다른 엑셀은 줄이 겹칠 때만 같은 문서의 판이다: 같은 부서 두 팀이 낸 _1·_2 파일을 판으로 묶어 한쪽이 빠졌다
      if (v.excel && list[0].excel && v.rows.filter((r) => newest.has(rowKey(r))).length < Math.ceil(Math.min(v.rows.length, newest.size) * 0.3)) continue;
      // 그 사람의 어느 판과든 같은 사람으로 보이면 그 사람의 앞 판이다 (한 글자씩 고쳐 간 세 판을 맨 뒤 판하고만 견주면 첫 판이 다른 사람이 된다)
      const mine = idRow(v.rows[0]);
      const later = keptDocs.find((k) => k.group.some((g) => !otherPerson(g, mine)));
      if (!later) {
        const SAME_NAME = '이름이 같은 다른 사람으로 보여 둘 다 넣었습니다. 같은 사람이 고쳐 낸 것이면 앞 문서를 빼고 다시 모으세요';
        for (const row of [...keptDocs.flatMap((k) => k.rows), ...v.rows]) if (!row.note?.includes(SAME_NAME)) row.note = row.note ? `${row.note} · ${SAME_NAME}` : SAME_NAME;
        keptDocs.push({ ...v, group: [mine] });
        continue;
      }
      later.group.push(mine);
      for (const row of v.rows) {
        row.skip = true;
        row.note = `같은 ${row.dept ? '부서가' : '사람이'} 나중에 낸 ${later.file}을(를) 합계에 넣고 이 판은 뺐습니다`;
        // 뺀 판의 값은 비운다: 고친 판에서 지운 주민등록번호 같은 값이 수합 엑셀에 남았다
        row.cells = new Map();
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
  // 결과는 엑셀 이름에만, 제출 원본 자리에는 쓰지 않는다 (output_path 에 제출 원본을 주면 원본 한글 파일을 엑셀 바이트로 덮었다)
  if (formatOf(outPath) !== 'xlsx' || p.paths.some((x) => resolve(x) === resolve(outPath))) throw new Error('수합 결과는 .xlsx 이름으로, 제출 파일과 다른 자리에 저장하세요.');
  const xlsx = await buildXlsx(book.sheets);
  let backup: string | null | undefined;
  try {
    // 읽기 전용으로 잠가 둔 앞 결과는 덮지 않는다 (옆에 쓰고 바꿔 넣으면 권한과 상관없이 덮였다)
    await access(outPath, constants.W_OK).catch((err: NodeJS.ErrnoException) => { if (err.code === 'EACCES' || err.code === 'EPERM') throw new Error(READ_ONLY); });
    backup = await writeWithBackup(outPath, xlsx, () => atomicWriteFile(outPath, xlsx));
  } catch (err) {
    throw p.output_path ? againError(err, !!p.overwrite) : err;
  }
  sendProgress({ current: total, total, message: `${rows.length}줄을 모았습니다` });

  // 따로 볼 문서만 낸 부서(check)는 낸 것이 있어 독촉하지 않는다: 제출 현황·결과에 "따로 확인"으로 알린다
  const missing = status.filter((s) => s.in_roster && !s.submitted && !s.check).map((s) => s.dept);
  // 모은 제출 파일 수: 값을 옮긴 줄이 남은 파일만 (못 읽음·따로 볼 문서·뺀 판은 빼고). 효과 집계는 엑셀 줄 수가 아니라 이것을 센다:
  // 400명 명단 CSV 하나가 "문서 수합 400문서"로 잡혔다
  const submissions = new Set(rows.filter((r) => !r.skip).map((r) => rowPath.get(r))).size;
  return {
    output_path: outPath,
    ...(backup ? { backup_path: backup } : {}),
    rows: rows.length,
    submissions,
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

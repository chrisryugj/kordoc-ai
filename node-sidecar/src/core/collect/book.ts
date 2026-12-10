/** 문서 수합 — 모은 행 → 엑셀 두 장(수합·제출 현황)·합계·빈칸 표시·독촉 글
 *
 * 합계는 값이 모두 숫자(끝에 명·원·건 같은 단위가 붙어도 됨)인 열만 낸다. 번호·전화·날짜·시기 같은 열은 숫자여도 더하지 않는다.
 */

import type { CollectGatherResult } from '../../types/rpc-contract.js';
import type { Sheet } from '../excel/xlsx.js';

export interface Column {
  key: string;
  label: string;
  required: boolean;
}

export interface GatherRow {
  file: string;
  dept: string;
  /** 열 key → 값 */
  cells: Map<string, string>;
  /** 비고 칸 글 */
  note?: string;
  /** 값을 못 옮긴 행 (서식이 다르거나 못 읽음): 빈칸·합계에서 뺀다 */
  skip?: boolean;
}

const UNIT = '명|원|천원|만원|백만원|억원|건|개|개소|곳|회|대|권|부|가구|세대|kg|㎏|㎡|m²|톤|시간';
/** 숫자에 곱하는 단위 — 단위 없는 값과 섞이면 합계를 내지 않는다 */
const MULTIPLIER = /^(천원|만원|백만원|억원)$/;
const NUMERIC = new RegExp(`^([-+]?(?:\\d{1,3}(?:,\\d{3})+|0|[1-9]\\d*)(?:\\.\\d+)?)\\s*(${UNIT})?$`);
// "행사일"·"마감일"처럼 "일"로 끝나는 이름은 날짜다("11.10" 을 더하면 뜻 없는 합계가 나온다). 세는 날 수(소요일·근무일)는 더한다
// 이름이 그 말로 "끝날" 때만 뺀다. 어디든 들어 있으면 빼던 때는 금액·수량 열이 이름 때문에 합계에서 빠졌다
// ("1분기 집행액"·"전년도 집행액"·"전화 상담 건수"·"연령별 인원"·"1학년 학생수"). 끝의 괄호 설명("(명)"·"(내선)")은 떼고 본다
// 비율·단가·평균은 더하면 뜻이 없다(집행률 85.5 + 90 = 175.5): 률·율·비중·단가로 끝나거나, 이름에 평균·%가 든 열
const NOT_SUMMED = /(?:번호|전화|연락처|내선|휴대폰|우편|연도|년도|일자|날짜|기간|시기|일시|생년|주민|코드|순번|연번|차수|회차|순위|등급|학년|학번|사번|나이|연령|률|율|비중|단가)$|^분기$|^no\.?$|^월$|(?<!소요|근무|작업|출장|사용|휴가|연가)일$|평균/i;
const labelCore = (label: string) => label.replace(/\s/g, '').replace(/[(（[][^)）\]]*[)）\]]$/, '');

export function numberOf(v: string): number | null {
  const m = NUMERIC.exec(v.trim());
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

/** 열마다 합계 (더할 수 있는 열만) */
export function columnTotals(columns: Column[], rows: GatherRow[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const col of columns) {
    if (NOT_SUMMED.test(labelCore(col.label)) || /[%％]/.test(col.label)) continue;
    // 줄표만 적은 칸("-")은 빈칸이다: 한 칸만 있어도 그 열 합계가 통째로 빠졌다
    const vals = rows.filter((r) => !r.skip).map((r) => (r.cells.get(col.key) ?? '').trim()).filter((v) => v && !/^[-‐–\u2014\u2015ㅡ]+$/.test(v));
    if (!vals.length) continue;
    const nums = vals.map(numberOf);
    if (nums.some((n) => n === null)) continue;
    // 단위가 섞인 열(5천원 · 3만원 · 200원)은 숫자만 더하면 틀린 합계가 된다 → 내지 않는다 (단위 없는 값은 같은 단위로 본다)
    const units = vals.map((v) => NUMERIC.exec(v)?.[2]);
    if (new Set(units.filter(Boolean)).size > 1) continue;
    // 단, 배수 단위(천원·만원·백만원·억원)를 쓴 값과 단위 없는 값이 섞이면 같은 단위로 볼 수 없다("3만원" + "30,000" 은 30,003 이 아니다)
    if (units.some((u) => u && MULTIPLIER.test(u)) && units.some((u) => !u)) continue;
    out.set(col.key, Math.round((nums as number[]).reduce((a, b) => a + b, 0) * 1e6) / 1e6);
  }
  return out;
}

const blanksOf = (columns: Column[], r: GatherRow) => (r.skip ? 0 : columns.filter((c) => c.required && !(r.cells.get(c.key) ?? '').trim()).length);

export function buildBook(columns: Column[], rows: GatherRow[], status: CollectGatherResult['status'], hasRoster: boolean): { sheets: Sheet[]; totals: Map<string, number>; blanks: number } {
  const noted = rows.some((r) => r.note);
  // 제출물에 '비고' 열이 흔해서 수합이 다는 말은 따로 '확인 사항' 열에
  // 제출물 열 이름도 "부서"면 수합이 맞춘 부서 열은 이름을 달리한다 (같은 이름 열이 둘 생겼다)
  const deptHead = columns.some((c) => c.label.replace(/\s/g, '') === '부서') ? '맞춘 부서' : '부서';
  const header = ['제출 파일', deptHead, ...columns.map((c) => c.label), ...(noted ? ['확인 사항'] : [])];
  const body: string[][] = [];
  const marks: Array<{ r: number; c: number }> = [];
  let blanks = 0;
  rows.forEach((row, i) => {
    body.push([row.file, row.dept, ...columns.map((c) => row.cells.get(c.key) ?? ''), ...(noted ? [row.note ?? ''] : [])]);
    if (row.skip) return;
    columns.forEach((c, j) => {
      if (c.required && !(row.cells.get(c.key) ?? '').trim()) {
        marks.push({ r: i + 1, c: j + 2 });
        blanks++;
      }
    });
  });
  const totals = columnTotals(columns, rows);
  const sheetRows = [header, ...body];
  const bold: number[] = [];
  if (totals.size) {
    sheetRows.push(['합계', '', ...columns.map((c) => (totals.has(c.key) ? String(totals.get(c.key)) : '')), ...(noted ? [''] : [])]);
    bold.push(sheetRows.length - 1);
  }

  const statusRows = status.map((s) => [
    s.dept ? (hasRoster && !s.in_roster ? `${s.dept} (명단에 없음)` : s.dept) : '부서 확인 필요',
    s.submitted ? '제출' : s.check ? '따로 확인' : s.unreadable ? '다시 받아야 함' : '미제출',
    s.files.join('\n'),
    s.submitted ? String(s.blanks) : '',
  ]);
  const statusMarks = statusRows.flatMap((r, i) => (r[1] !== '제출' ? [{ r: i + 1, c: 1 }] : []));
  return {
    sheets: [
      { name: '수합', header: true, rows: sheetRows, marks, bold },
      { name: '제출 현황', header: true, rows: [['부서', '제출 여부', '파일', '빈칸 수'], ...statusRows], marks: statusMarks },
    ],
    totals,
    blanks,
  };
}

/** 제출 현황 — 명단 순서대로, 그 뒤 명단에 없는 부서(이름 순), 마지막에 부서를 모르는 파일 */
export function buildStatus(
  roster: string[],
  subs: Array<{ file: string; path?: string; dept: string; in_roster: boolean; failed?: boolean; separate?: boolean }>,
  rows: GatherRow[],
  columns: Column[],
): CollectGatherResult['status'] {
  const blanksBy = new Map<string, number>();
  for (const r of rows) blanksBy.set(r.dept, (blanksBy.get(r.dept) ?? 0) + blanksOf(columns, r));
  // 이름과 전체 경로를 같은 차례로 (하위 폴더의 같은 이름 파일을 가른다)
  const filesBy = new Map<string, Array<{ file: string; path: string; failed?: boolean; separate?: boolean }>>();
  for (const s of subs) filesBy.set(s.dept, [...(filesBy.get(s.dept) ?? []), { file: s.file, path: s.path ?? s.file, failed: s.failed, separate: s.separate }]);
  const entry = (dept: string, in_roster: boolean) => {
    const list = filesBy.get(dept) ?? [];
    // 읽지 못한 파일만 낸 부서는 제출이 아니다(다시 받아야 한다): "제출"로 적어 독촉에서 빠졌다
    const unreadable = list.length > 0 && list.every((f) => f.failed);
    // 값을 하나도 옮기지 못한 문서(서식이 달라 따로 볼 문서)만 낸 부서는 "따로 확인": "제출 · 빈칸 0"으로 적혀 다 채워 낸 부서와 같아 보였다.
    // 낸 것은 있으니 독촉(missing)에는 넣지 않는다
    const check = list.length > 0 && !unreadable && list.every((f) => f.failed || f.separate);
    return {
      dept, in_roster, submitted: list.length > 0 && !unreadable && !check, ...(unreadable ? { unreadable } : {}), ...(check ? { check } : {}),
      files: list.map((f) => f.file), paths: list.map((f) => f.path), blanks: blanksBy.get(dept) ?? 0,
    };
  };
  const out: CollectGatherResult['status'] = roster.map((dept) => entry(dept, true));
  const rosterSet = new Set(roster);
  const others = [...filesBy.keys()].filter((d) => d && !rosterSet.has(d)).sort((a, b) => a.localeCompare(b, 'ko'));
  for (const dept of others) out.push(entry(dept, false));
  if (filesBy.has('')) out.push(entry('', false));
  return out;
}

/** 미제출 부서에 보낼 짧은 독촉 글 (메신저·메일에 붙여 넣는 글) */
export function reminderText(missing: string[], title: string, deadline?: string): string {
  if (!missing.length) return '';
  const what = title ? `「${title}」` : '요청드린 자료';
  return [
    `${what} 제출을 다시 부탁드립니다.`,
    '',
    `아직 받지 못한 부서: ${missing.join(', ')}`,
    // 기한을 안 넣었으면 그 줄을 뺀다 (빈 틀 "○○. ○○.(○)까지"가 그대로 보내졌다)
    ...(deadline?.trim() ? [`제출 기한: ${deadline.trim()}까지`] : []),
    '',
    deadline?.trim() ? '바쁘시겠지만 기한 안에 제출하여 주시기 바랍니다. 이미 보내셨다면 이 안내는 넘겨 주십시오. 감사합니다.' : '바쁘시겠지만 서둘러 제출하여 주시기 바랍니다. 이미 보내셨다면 이 안내는 넘겨 주십시오. 감사합니다.',
  ].join('\n');
}

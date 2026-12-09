/** 문서 수합 — 같은 서식 한글 5개 + 엑셀·CSV 제출물 + 서식이 다른 문서 + 부서 명단 → 엑셀(수합·제출 현황)·미제출·독촉 글·다시 만들기 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx, parse } from 'kordoc';
import { call, sample, setupEnv } from './doc-helpers.js';
import { buildXlsx } from '../src/core/excel/xlsx.js';
import { colKey } from '../src/core/collect/gather.js';
import { deptStem, matchDept, rosterFromText } from '../src/core/collect/dept.js';
import { columnTotals, numberOf } from '../src/core/collect/book.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const DEPTS = ['총무과', '기획예산과', '민원봉사과', '복지정책과', '도시계획과'];
const ROSTER = ['총무과', '기획예산과', '민원봉사과', '복지정책과', '도시계획과', '세무과', '가온1동', '교통행정과', '환경위생과', '문화체육과'];
let env: ReturnType<typeof setupEnv>;
let dir: string;
let files: string[];

type Cell = { v: string; s: string };
/** 시험용 xlsx 읽기 — 시트 이름 → 칸 주소 → 값·스타일 번호 */
async function readBook(path: string): Promise<Record<string, Record<string, Cell>>> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const wb = await zip.file('xl/workbook.xml')!.async('string');
  const names = [...wb.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]);
  const out: Record<string, Record<string, Cell>> = {};
  for (const [i, name] of names.entries()) {
    const xml = await zip.file(`xl/worksheets/sheet${i + 1}.xml`)!.async('string');
    const cells: Record<string, Cell> = {};
    for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const s = /s="(\d+)"/.exec(m[2])?.[1] ?? '0';
      const inner = m[3] ?? '';
      const v = /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '';
      cells[m[1]] = { v: v.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"'), s };
    }
    out[name] = cells;
  }
  return out;
}
/** 한 행의 값들 (A부터 열 수만큼) */
const rowOf = (cells: Record<string, Cell>, r: number, cols = 12) => Array.from({ length: cols }, (_, c) => cells[`${String.fromCharCode(65 + c)}${r}`]?.v ?? '');
const findRow = (cells: Record<string, Cell>, text: string) => {
  for (let r = 1; r < 200; r++) if (rowOf(cells, r).includes(text)) return r;
  return -1;
};

beforeAll(async () => {
  env = setupEnv();
  dir = join(env.work, '제출물');
  mkdirSync(dir, { recursive: true });
  files = DEPTS.map((d) => {
    const to = join(dir, `교육수요조사서_${d}.hwpx`);
    copyFileSync(sample(`취합/교육수요조사서_${d}.hwpx`), to);
    return to;
  });
  // 도시계획과 제출물은 희망 시기 칸을 비워 낸 것 (빈 필수 칸)
  const zip = await JSZip.loadAsync(readFileSync(files[4]));
  for (const name of Object.keys(zip.files).filter((n) => /Contents\/section\d+\.xml$/.test(n))) {
    const xml = await zip.file(name)!.async('string');
    zip.file(name, xml.replace(/>12월</, '><'));
  }
  writeFileSync(files[4], await zip.generateAsync({ type: 'nodebuffer' }));

  // 엑셀 제출물 (제목 줄 + 머리 줄 이름이 조금 다름 + 합계 줄) — 세무과
  const tax = join(dir, '교육수요_세무과.xlsx');
  writeFileSync(tax, await buildXlsx([{ name: '제출', rows: [
    ['2026년 하반기 직무교육 수요조사 (세무과)'],
    ['부서', '담당자', '내선 번호', '희망교육과정', '희망 인원(명)', '희망 시기', '비고'],
    ['세무과', '한누리', '1701', '지방세 체납 관리 실무', '3', '11월', '오전 희망'],
    ['세무과', '서다인', '1702', '', '2', '12월', ''],
    ['합계', '', '', '', '5', '', ''],
  ] }]));
  // CSV 제출물 — 파일 이름에 부서가 없고 칸에 동 이름만 (가온1동)
  const dong = join(dir, '수요조사_제출.csv');
  writeFileSync(dong, '﻿부서명,담당자,내선번호,희망 교육과정,희망 인원,희망 시기\r\n가온 1동,문하늘,2101,민원 응대 실무,4명,10월\r\n');
  // 서식이 다른 문서 (표 없이 글만) — 교통행정과
  const other = join(dir, '교통행정과_의견서.hwpx');
  writeFileSync(other, Buffer.from(await markdownToHwpx('# 교육 수요 의견\n\n교통행정과는 이번 조사에 별도 서식 없이 의견만 드립니다. 운전직 안전교육이 필요합니다.')));
  files.push(tax, dong, other);
});

describe('부서 이름 맞추기', () => {
  it('명단 글: 줄·쉼표·번호·괄호 설명·머리말', () => {
    expect(rosterFromText('부서명\n1. 총무과\n2) 기획예산과(예산팀 포함), 민원봉사과\n총무과\n\n')).toEqual(['총무과', '기획예산과', '민원봉사과']);
  });
  it('줄기·끝말 바뀜·띄어쓰기', () => {
    expect(deptStem('총무과')).toBe('총무');
    expect(deptStem('가온1동')).toBe('가온1');
    expect(matchDept(ROSTER, { path: '/x/수요조사_총무팀.hwpx', values: [], text: '' })).toEqual({ dept: '총무과', in_roster: true });
    expect(matchDept(ROSTER, { path: '/x/제출.csv', values: ['가온 1동'], text: '' })).toEqual({ dept: '가온1동', in_roster: true });
    // 본문은 온이름이나 줄기+과·팀·동만: "가온시" 는 가온1동이 아니다
    expect(matchDept(ROSTER, { path: '/x/제출.hwpx', values: [], text: '가온시 세무팀에서 제출합니다' })).toEqual({ dept: '세무과', in_roster: true });
    expect(matchDept(['가온동'], { path: '/x/제출.hwpx', values: [], text: '가온시장 귀하' }).in_roster).toBe(false);
    // 명단 없으면 부서 칸 → 파일 이름 토막
    expect(matchDept([], { path: '/x/조사서_도시계획과.hwpx', values: [], text: '' }).dept).toBe('도시계획과');
  });
  it('파일 이름의 낱말 속에 부서 줄기가 들어 있을 뿐이면 그 부서로 보지 않는다', () => {
    const roster = ['교육과', '조사과', '총무과', '홍보과'];
    expect(matchDept(roster, { path: '/x/교육수요조사_최종.xlsx', values: [], text: '' }).in_roster).toBe(false);
    expect(matchDept(roster, { path: '/x/수요조사 제출(김가온).hwpx', values: [], text: '' }).in_roster).toBe(false);
    expect(matchDept(roster, { path: '/x/홍보계획_제출.hwpx', values: [], text: '' }).in_roster).toBe(false);
    // 토막이 줄기 그대로이거나 끝말만 다르면 그 부서
    expect(matchDept(roster, { path: '/x/수요조사_총무.hwpx', values: [], text: '' })).toEqual({ dept: '총무과', in_roster: true });
    expect(matchDept(roster, { path: '/x/수요조사 (홍보팀).hwpx', values: [], text: '' })).toEqual({ dept: '홍보과', in_roster: true });
    expect(matchDept(roster, { path: '/x/교육과_수요조사.hwpx', values: [], text: '' })).toEqual({ dept: '교육과', in_roster: true });
    // 온이름도 다른 낱말의 앞부분이면 아니다("교육과정"). 온이름과 줄기 토막이 다른 부서를 가리키면 뒤에 나온 쪽
    expect(matchDept(roster, { path: '/x/2027 교육과정 수요조사_1.hwpx', values: [], text: '' }).in_roster).toBe(false);
    expect(matchDept(roster, { path: '/x/교육과정 운영계획_총무.hwpx', values: [], text: '' })).toEqual({ dept: '총무과', in_roster: true });
    expect(matchDept(roster, { path: '/x/총무과 요청자료_홍보.hwpx', values: [], text: '' })).toEqual({ dept: '홍보과', in_roster: true });
    // 줄기만인 토막이 앞·가운데에 있으면 보통 낱말 ("정보과학 교육 수요조사"의 교육)
    expect(matchDept([...roster, '정보과'], { path: '/x/정보과학 교육 수요조사.hwpx', values: [], text: '' })).toEqual({ dept: '', in_roster: false });
    expect(matchDept(roster, { path: '/x/교육 수요조사.hwpx', values: [], text: '' }).in_roster).toBe(false);
  });

  it('명단에 없으면 파일 이름 토막으로 짐작하되 "결과"·"성과" 같은 낱말은 부서가 아니다', () => {
    expect(matchDept(['총무과'], { path: '/x/안전과제 발굴 조사 결과.hwpx', values: [], text: '' })).toEqual({ dept: '', in_roster: false });
    expect(matchDept([], { path: '/x/2026 추진 성과.hwpx', values: [], text: '' }).dept).toBe('');
    expect(matchDept([], { path: '/x/홍보과 결과.hwpx', values: [], text: '' }).dept).toBe('홍보과');
  });

  it('부서 이름 뒤에 낱말이 붙거나 띄어 쓴 파일 이름도 그 부서로 맞춘다 (이름에 빈칸이 든 부서 포함)', () => {
    const roster = ['주민자치 지원팀', '구의제1동', '총무과', '교육과'];
    expect(matchDept(roster, { path: '/x/주민자치 지원팀 제출자료.hwpx', values: [], text: '' })).toEqual({ dept: '주민자치 지원팀', in_roster: true });
    expect(matchDept(roster, { path: '/x/구의제1동주민센터 제출.hwpx', values: [], text: '' })).toEqual({ dept: '구의제1동', in_roster: true });
    expect(matchDept(roster, { path: '/x/총무과제출자료.hwpx', values: [], text: '' })).toEqual({ dept: '총무과', in_roster: true });
    expect(matchDept(roster, { path: '/x/교육과 수요조사.hwpx', values: [], text: '' })).toEqual({ dept: '교육과', in_roster: true });
    expect(matchDept(roster, { path: '/x/교육과정 수요조사.hwpx', values: [], text: '' }).in_roster).toBe(false);
  });

  it('엑셀 쓰기: 소수는 숫자 칸으로 두고 적힌 자릿수 그대로 보이는 표시 형식을 준다. 날짜·번호 열은 더하지 않는다', async () => {
    const JSZip = (await import('jszip')).default;
    const buf = await buildXlsx([{ name: '표', rows: [['행사일', '준공', '금액', '비율', '수량'], ['11.10', '2026.10', '1,234.5', '3.5', '1,200'], ['84.90', '12.50', '100.00', '3.0', '7']], bold: [2] }]);
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    const styles = await zip.file('xl/styles.xml')!.async('string');
    // 글 칸이 아니라 숫자 칸 (엑셀의 SUM 에서 빠지지 않는다)
    for (const v of ['11.10', '2026.10', '1234.5', '84.90', '12.50', '100.00', '3.0']) expect(xml, v).toContain(`<v>${v}</v>`);
    expect(xml).not.toContain('<t xml:space="preserve">11.10</t>');
    // 그 칸의 서식이 가리키는 표시 형식이 적힌 자릿수와 같다
    const xfs = [...styles.match(/<cellXfs[\s\S]*<\/cellXfs>/)![0].matchAll(/<xf [^>]*numFmtId="(\d+)"[^>]*>/g)].map((m) => m[1]);
    expect(Number(styles.match(/<cellXfs count="(\d+)"/)![1])).toBe(xfs.length);
    const fmtOf = (value: string) => {
      const s = Number(new RegExp(`s="(\\d+)"><v>${value.replace('.', '\\.')}</v>`).exec(xml)![1]);
      return new RegExp(`numFmtId="${xfs[s]}" formatCode="([^"]+)"`).exec(styles)?.[1];
    };
    expect(fmtOf('11.10')).toBe('0.00');
    expect(fmtOf('1234.5')).toBe('#,##0.0');
    expect(fmtOf('3.5')).toBe('0.0');
    expect(fmtOf('100.00')).toBe('0.00');
    expect(xml).toContain('<v>1200</v>');
    const cols = ['행사일', 'No.', '순위', '소요일', '금액'].map((label) => ({ key: label, label, required: false }));
    const rows = [['11.10', '1', '2', '3', '100'], ['11.24', '2', '1', '4', '200']].map((v, i) => ({ file: `f${i}`, dept: '', cells: new Map(cols.map((c, j) => [c.key, v[j]])) }));
    expect([...columnTotals(cols, rows).keys()]).toEqual(['소요일', '금액']);
    // 이름에 번호·전화·분기·연도 같은 말이 "들어 있기만" 한 금액·수량 열은 더한다. 그 말로 끝나는 열은 안 더한다
    const summed = (label: string) => columnTotals([{ key: 'k', label, required: false }], [{ file: 'f', dept: '', cells: new Map([['k', '3']]) }, { file: 'g', dept: '', cells: new Map([['k', '4']]) }]).has('k');
    for (const l of ['1분기 집행액', '2분기', '분기별 실적', '1등급 인원', '2회차 참석자', '연가 사용일', '휴가일', '전년도 집행액', '2026년도 예산액', '기간별 집행액', '주민참여 예산', '전화 상담 건수', '우편 발송 건수', '번호판 교체 대수', '1학년 학생수', '연령별 인원', '희망 인원(명)', '1일 이용자', '근무일수']) expect(summed(l), l).toBe(true);
    for (const l of ['내선 번호', '전화번호(내선)', '우편번호', '분기', '등급', '회차', '차수', '학년', '연령', '사업 연도', '교육 기간', '희망 시기', '접수일', '생년월일', '순번', 'No']) expect(summed(l), l).toBe(false);
  });

  it('열 이름: 띄어쓰기·괄호 설명·흔한 다른 이름', () => {
    expect(colKey('희망 인원(명)')).toBe(colKey('희망인원'));
    expect(colKey('부서')).toBe(colKey('부서명'));
    expect(colKey('내선 번호')).toBe(colKey('연락처'));
  });
  it('합계: 단위 붙은 숫자는 더하고 번호·시기 열은 빼고, 글이 섞이면 안 더한다', () => {
    expect(numberOf('6명')).toBe(6);
    expect(numberOf('1,200원')).toBe(1200);
    expect(numberOf('0101')).toBeNull();
    const cols = [{ key: 'a', label: '희망 인원', required: true }, { key: 'b', label: '내선번호', required: true }, { key: 'c', label: '비고', required: false }];
    const rows = [
      { file: '1', dept: '', cells: new Map([['a', '6명'], ['b', '1201'], ['c', '3']]) },
      { file: '2', dept: '', cells: new Map([['a', '4'], ['b', '1302'], ['c', '없음']]) },
    ];
    expect([...columnTotals(cols, rows)]).toEqual([['a', 10]]);
  });
  it('합계: 단위가 섞인 열은 더하지 않는다 (5천원 + 3만원 + 200원 은 208 이 아니다)', () => {
    const cols = [{ key: 'a', label: '소요 예산', required: true }, { key: 'b', label: '참석 인원', required: true }];
    const row = (a: string, b: string) => ({ file: a, dept: '', cells: new Map([['a', a], ['b', b]]) });
    expect([...columnTotals(cols, [row('5천원', '3명'), row('3만원', '4명'), row('200원', '2')])]).toEqual([['b', 9]]);
    expect([...columnTotals(cols, [row('5천원', '1'), row('30천원', '1')])]).toEqual([['a', 35], ['b', 2]]);
    // 배수 단위와 단위 없는 값이 섞이면 같은 단위로 볼 수 없다 ("3만원" + "30,000" 은 30,003 이 아니다). 명·건은 섞여도 더한다
    expect([...columnTotals(cols, [row('3만원', '3명'), row('30,000', '2')])]).toEqual([['b', 5]]);
  });
  it('합계: 비율·단가·평균 열은 더하지 않는다 (집행률 85.5 + 90 은 175.5 가 아니다)', () => {
    const labels = ['집행률(%)', '단가(원)', '평균 점수', '달성(%)', '예산 비중', '집행액'];
    const cols = labels.map((label, i) => ({ key: String(i), label, required: true }));
    const row = (vals: string[]) => ({ file: vals[0], dept: '', cells: new Map(vals.map((v, i) => [String(i), v])) });
    expect([...columnTotals(cols, [row(['85.5', '12,000', '80', '90', '40', '1,000']), row(['90', '15,000', '80', '95', '60', '2,000'])])]).toEqual([['5', 3000]]);
  });
});

describe('collect_roster', () => {
  it('붙여 넣은 글·엑셀 명단', async () => {
    expect((await call('collect_roster', { text: ROSTER.join('\n') })).names).toEqual(ROSTER);
    const p = join(env.work, '부서명단.xlsx');
    writeFileSync(p, await buildXlsx([{ name: '명단', rows: [['연번', '부서명', '부서장'], ...ROSTER.map((d, i) => [String(i + 1), d, '홍길동'])] }]));
    expect((await call('collect_roster', { path: p })).names).toEqual(ROSTER);
    await expect(call('collect_roster', { text: '  \n' })).rejects.toThrow(/한 줄에 하나씩/);
  });
});

describe('collect_gather', () => {
  let first: any;

  it('한글 5개 + 엑셀 + CSV + 다른 서식 → 수합 시트·합계·빈칸·제출 현황·미제출·독촉 글', async () => {
    first = await call('collect_gather', { paths: files, roster: ROSTER, deadline: '10. 20.(화)' });
    expect(first.failed).toEqual([]);
    expect(first.by_kind).toEqual({ form: 5, excel: 2, ai: 0 });
    // 한글 5줄 + 세무과 2줄(합계 줄 뺌) + 가온1동 1줄 + 따로 볼 문서 1줄
    expect(first.rows).toBe(9);
    expect(first.columns.slice(0, 7).map((c: { label: string }) => c.label)).toEqual(['부서명', '담당자', '내선번호', '희망 교육과정', '희망 인원', '희망 시기', '건의 사항']);
    expect(first.columns.find((c: { label: string }) => c.label === '비고')).toMatchObject({ required: false });
    expect(first.columns.find((c: { label: string }) => c.label === '희망 인원').total).toBe(6 + 4 + 9 + 7 + 5 + 3 + 2 + 4);
    expect(first.separate).toEqual([{ path: files[7], dept: '교통행정과', reason: expect.stringMatching(/^표나 누름틀 칸이 없는 문서입니다.*다시 받으세요\.$/) }]);
    expect(first.missing).toEqual(['환경위생과', '문화체육과']);
    expect(first.title).toBe('2026년 하반기 직무교육 수요조사서');
    expect(first.reminder).toContain('「2026년 하반기 직무교육 수요조사서」');
    expect(first.reminder).toContain('아직 받지 못한 부서: 환경위생과, 문화체육과');
    expect(first.reminder).toContain('제출 기한: 10. 20.(화)까지');
    expect(first.reminder).not.toMatch(/[—–]/);
    // 빈 필수 칸: 도시계획과 희망 시기, 세무과 서다인 희망 교육과정·건의 사항 둘, 세무과 한누리 건의 사항, 가온1동 건의 사항
    expect(first.blanks).toBe(5);
    expect(basename(first.output_path)).toBe('2026년 하반기 직무교육 수요조사서_수합.xlsx');

    const book = await readBook(first.output_path);
    expect(Object.keys(book)).toEqual(['수합', '제출 현황']);
    const s = book['수합'];
    expect(rowOf(s, 1, 3)).toEqual(['제출 파일', '부서', '부서명']);
    // 제출물의 '비고' 열과 수합이 다는 '확인 사항' 열은 따로
    expect(rowOf(s, 1, 11).slice(9)).toEqual(['비고', '확인 사항']);
    // 명단 순서: 총무과가 첫 줄
    expect(rowOf(s, 2, 4)).toEqual(['교육수요조사서_총무과.hwpx', '총무과', '총무과', '이가람']);
    const city = findRow(s, '교육수요조사서_도시계획과.hwpx');
    expect(s[`H${city}`]).toMatchObject({ v: '', s: '5' }); // 희망 시기 빈칸 노란 표시
    const tax = findRow(s, '서다인');
    expect(rowOf(s, tax, 2)).toEqual(['교육수요_세무과.xlsx', '세무과']);
    expect(s[`F${tax}`]).toMatchObject({ v: '', s: '5' });
    const dong = findRow(s, '문하늘');
    expect(s[`B${dong}`].v).toBe('가온1동');
    const other = findRow(s, '교통행정과_의견서.hwpx');
    expect(rowOf(s, other, 12)).toContain('서식이 달라 따로 확인');
    const sum = findRow(s, '합계');
    expect(sum).toBe(11);
    expect(s[`G${sum}`]).toMatchObject({ v: '40', s: '7' });
    expect(s[`E${sum}`]?.v ?? '').toBe(''); // 내선번호는 더하지 않는다
    expect(Object.values(s).filter((c) => c.s === '5')).toHaveLength(5);

    const st = book['제출 현황'];
    expect(rowOf(st, 1, 4)).toEqual(['부서', '제출 여부', '파일', '빈칸 수']);
    expect(rowOf(st, 2, 4)).toEqual(['총무과', '제출', '교육수요조사서_총무과.hwpx', '0']);
    expect(rowOf(st, 6, 4)).toEqual(['도시계획과', '제출', '교육수요조사서_도시계획과.hwpx', '1']);
    expect(rowOf(st, 7, 4)).toEqual(['세무과', '제출', '교육수요_세무과.xlsx', '3']);
    expect(rowOf(st, 10, 2)).toEqual(['환경위생과', '미제출']);
    expect(st.B10.s).toBe('5');
    expect(rowOf(st, 11, 2)).toEqual(['문화체육과', '미제출']);
  }, 60_000);

  it('늦게 온 파일 더 넣기: 같은 파일에 다시 만들기(overwrite) 또는 번호 붙은 새 파일', async () => {
    const late = join(dir, '교육수요_환경위생과.csv');
    writeFileSync(late, '부서,담당자,내선번호,희망 교육과정,희망 인원,희망 시기,건의 사항\r\n환경위생과,오세찬,1801,식품위생 점검 실무,2,11월,없음\r\n');
    const again = await call('collect_gather', { paths: [...files, late], roster: ROSTER, output_path: first.output_path, overwrite: true });
    expect(again.output_path).toBe(first.output_path);
    expect(again.missing).toEqual(['문화체육과']);
    expect(again.rows).toBe(10);
    const st = (await readBook(again.output_path))['제출 현황'];
    expect(rowOf(st, 10, 3)).toEqual(['환경위생과', '제출', '교육수요_환경위생과.csv']);

    // 제출물 폴더 옆에 저장된 수합 엑셀은 폴더째 다시 넣어도 제출물로 치지 않는다
    const numbered = await call('collect_gather', { paths: [...files, late, first.output_path], roster: ROSTER, output_path: first.output_path });
    expect(numbered.rows).toBe(10);
    expect(numbered.skipped).toEqual([first.output_path]);
    expect(basename(numbered.output_path)).toBe('2026년 하반기 직무교육 수요조사서_수합 (2).xlsx');
    expect(existsSync(numbered.output_path)).toBe(true);
  }, 60_000);

  it('엑셀 제출물은 머리 줄이 같은 시트를 모두 모으고, 작성 예시 시트는 건너뛴다 (첫 시트만 읽어 둘째 시트가 빠지거나 예시 값이 합계에 들어갔다)', async () => {
    const d = join(env.base, '여러 시트 제출물');
    mkdirSync(d, { recursive: true });
    const a = join(d, '교육수요_총무과.xlsx');
    writeFileSync(a, await buildXlsx([
      { name: '작성 예시', rows: [['부서', '팀', '희망인원'], ['예시과', '1팀', '10']] },
      { name: '1팀', rows: [['부서', '팀', '희망인원'], ['총무과', '1팀', '3']] },
      { name: '2팀', rows: [['부서', '팀', '희망인원'], ['총무과', '2팀', '6']] },
    ]));
    const r = await call('collect_gather', { paths: [a], roster: ['총무과'], output_dir: join(d, 'out') });
    expect(r.rows).toBe(2);
    expect(r.columns.find((c: { label: string }) => c.label === '희망인원')?.total).toBe(9);
  }, 60_000);

  it('같은 부서 세 사람이 낸 같은 서식(내려받기 번호 (1)·(2))은 담당자가 다르면 판이 아니라 모두 센다', async () => {
    const d = join(env.base, '내려받기 번호');
    mkdirSync(d, { recursive: true });
    const edit = async (path: string, from: RegExp, to: string) => {
      const zip = await JSZip.loadAsync(readFileSync(path));
      for (const name of Object.keys(zip.files).filter((n) => /Contents\/section\d+\.xml$/.test(n))) zip.file(name, (await zip.file(name)!.async('string')).replace(from, to));
      writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));
    };
    const people = [['교육수요조사서.hwpx', '이가람', '6명'], ['교육수요조사서 (1).hwpx', '박하늘', '3명'], ['교육수요조사서 (2).hwpx', '최누리', '2명']];
    const paths: string[] = [];
    for (const [i, [n, who, count]] of people.entries()) {
      const p = join(d, n);
      copyFileSync(sample('취합/교육수요조사서_총무과.hwpx'), p);
      await edit(p, />이가람</, `>${who}<`);
      await edit(p, />6명</, `>${count}<`);
      const t = new Date(Date.now() - (3 - i) * 60_000);
      utimesSync(p, t, t);
      paths.push(p);
    }
    const r = await call('collect_gather', { paths, roster: ['총무과'], output_dir: join(d, 'out') });
    expect(r.rows).toBe(3);
    const book = await readBook(r.output_path);
    const notes = Object.values(book['수합']).map((c) => c.v).filter((v) => /이 판은 뺐습니다/.test(v));
    expect(notes).toEqual([]);
  }, 60_000);

  it('읽지 못한 파일만 낸 부서는 "다시 받아야 함"으로 적고 독촉 대상에 넣는다 ("제출"로 적어 독촉에서 빠졌다)', async () => {
    const d = join(env.base, '깨진 제출물');
    mkdirSync(d, { recursive: true });
    const bad = join(d, '교육수요_총무과.hwpx');
    writeFileSync(bad, 'not a zip');
    const ok = join(d, '교육수요_기획예산과.csv');
    writeFileSync(ok, '부서,팀,희망인원\n기획예산과,1팀,4\n');
    const r = await call('collect_gather', { paths: [bad, ok], roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(r.missing).toEqual(['총무과']);
    expect(r.status.find((s: { dept: string }) => s.dept === '총무과')).toMatchObject({ submitted: false, unreadable: true });
    const st = (await readBook(r.output_path))['제출 현황'];
    expect(Object.values(st).map((c) => c.v)).toContain('다시 받아야 함');
  }, 60_000);

  it('부서가 "…_수합.xlsx" 로 낸 제출물은 앞서 만든 수합 결과가 아니라 모은다 (이름만 보고 빼 미제출로 독촉했다)', async () => {
    const d = join(env.base, '이름이 수합인 제출물');
    mkdirSync(d, { recursive: true });
    const a = join(d, '교육수요_총무과_수합.xlsx');
    writeFileSync(a, await buildXlsx([{ name: '자료', rows: [['부서', '팀', '희망인원'], ['총무과', '1팀', '3'], ['총무과', '2팀', '5']] }]));
    const b = join(d, '교육수요_기획예산과.csv');
    writeFileSync(b, '부서,팀,희망인원\n기획예산과,1팀,4\n');
    const r = await call('collect_gather', { paths: [a, b], roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(r.skipped).toBeUndefined();
    expect(r.missing).toEqual([]);
    expect(r.rows).toBe(3);
  }, 60_000);

  it('같은 파일 바꾸기: 앞서 만든 엑셀을 엑셀에서 고쳐 저장했으면 .bak 을 남기고, 우리가 쓴 그대로면 남기지 않는다', async () => {
    const a = await call('collect_gather', { paths: files, roster: ROSTER, output_path: join(env.base, '수합 백업', '수합.xlsx') });
    const b = await call('collect_gather', { paths: files, roster: ROSTER, output_path: a.output_path, overwrite: true });
    expect(b.backup_path).toBeUndefined();
    expect(existsSync(`${a.output_path}.bak`)).toBe(false);
    // 담당자가 엑셀에서 열어 고치고 저장
    writeFileSync(a.output_path, Buffer.concat([readFileSync(a.output_path), Buffer.from('담당자 고침')]));
    const edited = readFileSync(a.output_path);
    const c = await call('collect_gather', { paths: files, roster: ROSTER, output_path: a.output_path, overwrite: true });
    expect(c.output_path).toBe(a.output_path);
    expect(c.backup_path).toBe(`${a.output_path}.bak`);
    expect(readFileSync(c.backup_path)).toEqual(edited);
    expect(readFileSync(a.output_path)).not.toEqual(edited);
  }, 90_000);

  it('명단 없이: 부서는 부서 칸·파일 이름에서, 미제출은 모름', async () => {
    const r = await call('collect_gather', { paths: files.slice(0, 5) });
    expect(r.missing).toEqual([]);
    expect(r.reminder).toBe('');
    expect(r.status.map((s: { dept: string }) => s.dept)).toEqual(['기획예산과', '도시계획과', '민원봉사과', '복지정책과', '총무과']);
    // 제출 현황에 전체 경로도 (files 와 같은 차례)
    for (const s of r.status as Array<{ files: string[]; paths: string[] }>) {
      expect(s.paths).toHaveLength(s.files.length);
      s.paths.forEach((p, i) => { expect(files.slice(0, 5)).toContain(p); expect(basename(p)).toBe(s.files[i]); });
    }
  }, 60_000);

  it('같은 부서가 고쳐 다시 낸 문서는 나중 판만 합계에 넣는다 (그 부서가 두 번 더해지지 않게)', async () => {
    const again = join(dir, '교육수요조사서_총무과_수정.hwpx');
    copyFileSync(files[0], again);
    const later = new Date(Date.now() + 60_000);
    utimesSync(again, later, later);
    const totals = (r: { columns: Array<{ label: string; total?: string | number }> }) => r.columns.filter((c) => c.total !== undefined).map((c) => [c.label, c.total]);
    const once = await call('collect_gather', { paths: files.slice(0, 5), roster: DEPTS, output_dir: join(env.work, 'a') });
    const twice = await call('collect_gather', { paths: [...files.slice(0, 5), again], roster: DEPTS, output_dir: join(env.work, 'b') });
    expect(totals(twice)).toEqual(totals(once));
    expect(totals(once).length).toBeGreaterThan(0);
    // 사람마다 따로 낸 문서(이름이 판 표시 말고도 다름)는 같은 부서여도 모두 센다
    const person = join(dir, '교육수요조사서_총무과_홍길동.hwpx');
    copyFileSync(files[0], person);
    const each = await call('collect_gather', { paths: [...files.slice(0, 5), person], roster: DEPTS, output_dir: join(env.work, 'c') });
    expect(totals(each)).not.toEqual(totals(once));
  }, 60_000);

  it('같은 부서가 고쳐 다시 낸 엑셀·CSV 도 나중 판만 합계에 넣는다 (여러 부서를 모은 표는 그대로)', async () => {
    const d = join(env.work, '엑셀 판');
    mkdirSync(d, { recursive: true });
    const a = join(d, '교육수요_총무과.csv');
    const b = join(d, '교육수요_총무과_수정.csv');
    const c = join(d, '교육수요_기획예산과.csv');
    writeFileSync(a, '부서,희망인원\n총무과,3\n');
    writeFileSync(b, '부서,희망인원\n총무과,5\n');
    writeFileSync(c, '부서,희망인원\n기획예산과,2\n');
    const later = new Date(Date.now() + 60_000);
    utimesSync(b, later, later);
    const r = await call('collect_gather', { paths: [a, b, c], roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(r.columns.find((x: { label: string }) => x.label === '희망인원')?.total).toBe(7);
    // 여러 부서를 한 파일에 모은 표 둘은 판이 아니다: 모두 센다
    const m1 = join(d, '교육수요_모음.csv');
    const m2 = join(d, '교육수요_모음_수정.csv');
    writeFileSync(m1, '부서,희망인원\n총무과,1\n기획예산과,1\n');
    writeFileSync(m2, '부서,희망인원\n총무과,2\n기획예산과,2\n');
    const all = await call('collect_gather', { paths: [m1, m2], roster: ['총무과', '기획예산과'], output_dir: join(d, 'out2') });
    expect(all.columns.find((x: { label: string }) => x.label === '희망인원')?.total).toBe(6);
  }, 60_000);

  it('머리가 두 줄인 엑셀(희망인원 > 남·여)은 아랫줄을 열 이름으로 읽는다', async () => {
    const d = join(env.work, '두 줄 머리');
    mkdirSync(d, { recursive: true });
    const paths: string[] = [];
    for (const [dept, m, w] of [['총무과', '3', '2'], ['세무과', '1', '4']]) {
      const p = join(d, `교육수요_${dept}.xlsx`);
      writeFileSync(p, await buildXlsx([{ name: '제출', rows: [['부서', '희망인원', ''], ['', '남', '여'], [dept, m, w]], merges: [{ r: 0, c: 0, rs: 2, cs: 1 }, { r: 0, c: 1, rs: 1, cs: 2 }] }]));
      paths.push(p);
    }
    const r = await call('collect_gather', { paths, roster: ['총무과', '세무과'], output_dir: join(d, 'out') });
    expect(r.rows).toBe(2);
    expect(r.columns.filter((c: { total?: number }) => c.total !== undefined).map((c: { label: string; total: number }) => [c.label, c.total])).toEqual([['남', 4], ['여', 6]]);
    // 가로로 합친 머리 칸 하나만 있는 한 줄 머리는 한 줄로 읽는다 (첫 자료 줄을 열 이름으로 삼지 않는다). 자료 줄도 같은 자리를 합쳐도
    const one = join(d, '교육수요_기획예산과.xlsx');
    writeFileSync(one, await buildXlsx([{ name: '제출', rows: [['부서', '추진 내용', '', '인원'], ['기획예산과', '교육', '연수', '3'], ['기획예산과', '워크숍', '', '2']], merges: [{ r: 0, c: 1, rs: 1, cs: 2 }, { r: 2, c: 1, rs: 1, cs: 2 }] }]));
    const flat = await call('collect_gather', { paths: [one], roster: ['기획예산과'], output_dir: join(d, 'out2') });
    expect(flat.failed).toEqual([]);
    expect(flat.rows).toBe(2);
    expect(flat.columns.find((c: { label: string }) => c.label === '인원')?.total).toBe(5);
  }, 60_000);

  it('하위 폴더의 같은 이름 파일을 경로로 가른다', async () => {
    const a = join(dir, '가', '조사서.hwpx');
    const b = join(dir, '나', '조사서.hwpx');
    mkdirSync(dirname(a), { recursive: true });
    mkdirSync(dirname(b), { recursive: true });
    copyFileSync(files[0], a);
    copyFileSync(files[1], b);
    const r = await call('collect_gather', { paths: [a, b] });
    const deptOf = (p: string) => (r.status as Array<{ dept: string; paths: string[] }>).find((s) => s.paths.includes(p))?.dept;
    expect(deptOf(a)).toBeTruthy();
    expect(deptOf(b)).toBeTruthy();
    expect(deptOf(a)).not.toBe(deptOf(b));
  }, 60_000);

  it('읽지 못한 파일은 실패로 남기고 나머지는 모은다', async () => {
    const bad = join(dir, '깨진파일_세무과.hwpx');
    writeFileSync(bad, 'PK not really');
    const r = await call('collect_gather', { paths: [files[0], files[1], bad], roster: ['총무과', '기획예산과', '세무과'] });
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].path).toBe(bad);
    // 읽지 못한 파일만 낸 부서는 제출이 아니다 — 다시 받아야 한다(독촉 대상)
    expect(r.status.find((s: { dept: string }) => s.dept === '세무과')).toMatchObject({ submitted: false, unreadable: true, files: ['깨진파일_세무과.hwpx'] });
    expect(r.missing).toContain('세무과');
    await expect(call('collect_gather', { paths: [] })).rejects.toThrow(/하나 이상/);
  }, 60_000);

  it('한 파일에 비슷한 이름·같은 이름 열이 함께 있으면 따로 둔다 (부서+팀명, 전화+내선, 금액 둘: 뒤 열이 사라지거나 합계에서 빠지지 않게)', async () => {
    const head = '부서,팀명,담당자,작성자,전화번호,내선번호,금액,금액';
    const a = join(dir, '겹침_총무과.csv');
    const b = join(dir, '겹침_세무과.csv');
    writeFileSync(a, `${head}\n총무과,서무팀,김가온,이나래,02-123-4567,1201,1000,300\n`);
    writeFileSync(b, `${head}\n세무과,부과팀,박다솜,최라온,02-123-4568,1302,3000,700\n`);
    const r = await call('collect_gather', { paths: [a, b] });
    const labels = r.columns.map((c: { label: string }) => c.label);
    expect(labels).toEqual(['부서', '팀명', '담당자', '작성자', '전화번호', '내선번호', '금액', '금액 (2)']);
    const total = (label: string) => r.columns.find((c: { label: string }) => c.label === label)?.total;
    expect(total('금액')).toBe(4000);
    expect(total('금액 (2)')).toBe(1000);
    const back = await parse(readFileSync(r.output_path));
    const md = back.success ? back.markdown : '';
    for (const v of ['서무팀', '부과팀', '이나래', '최라온', '1201', '1302']) expect(md).toContain(v);
    // 파일 사이에서는 그대로 묶는다: 한 파일은 "부서", 다른 파일은 "소속" 이어도 한 열
    const c = join(dir, '묶음_가.csv');
    const d = join(dir, '묶음_나.csv');
    writeFileSync(c, '부서,인원\n총무과,3\n');
    writeFileSync(d, '소속,인원\n세무과,4\n');
    const r2 = await call('collect_gather', { paths: [c, d] });
    expect(r2.columns.map((x: { label: string }) => x.label)).toEqual(['부서', '인원']);
  }, 60_000);
});

describe('한글 명단형 표 제출물', () => {
  it('머리 줄 + 연번 자료 줄 표는 엑셀처럼 줄마다 한 행으로 모은다 (첫 줄만 엉뚱한 열로 읽고 성공이라 하던 것)', async () => {
    const d = join(dir, '명단형');
    mkdirSync(d, { recursive: true });
    const depts: Array<[string, string[][]]> = [
      ['총무과', [['1', '김가온', '주무관', '엑셀 실무'], ['2', '이나라', '주무관', 'AI 활용'], ['3', '박다온', '팀장', '보고서 작성']]],
      ['기획예산과', [['1', '최라온', '주무관', '엑셀 실무'], ['2', '정마루', '사무관', '예산 실무']]],
      ['복지정책과', [['1', '한바다', '주무관', 'AI 활용']]],
    ];
    const paths: string[] = [];
    for (const [dept, rows] of depts) {
      const md = `# 직무교육 신청 명단\n\n| 부서명 | ${dept} |\n| --- | --- |\n| 담당자 | 담당${dept} |\n\n| 연번 | 성명 | 직급 | 희망 과정 |\n| --- | --- | --- | --- |\n${rows.map((r) => `| ${r.join(' | ')} |`).join('\n')}\n`;
      const p = join(d, `신청명단_${dept}.hwpx`);
      writeFileSync(p, Buffer.from(await markdownToHwpx(md)));
      paths.push(p);
    }
    const r = await call('collect_gather', { paths, roster: ['총무과', '기획예산과', '복지정책과'] });
    // 위 정보 표의 담당자 칸은 명단 줄마다 붙인다(45차: 빠졌다)
    expect(r.columns.map((c: { label: string }) => c.label)).toEqual(['연번', '성명', '직급', '희망 과정', '담당자']);
    expect(r.rows).toBe(6);
    expect(r.by_kind).toMatchObject({ form: 3, excel: 0 });
    const md = (await parse(readFileSync(r.output_path))) as { success: boolean; markdown: string };
    expect(md.markdown).toContain('| 신청명단_복지정책과.hwpx | 복지정책과 | 1 | 한바다 | 주무관 | AI 활용 |');
  }, 60_000);
});

describe('엑셀 위쪽 정보 줄', () => {
  it('"부서명: 총무과 | 작성자: …" 줄은 열 이름이 아니다 (그 줄을 머리로 읽어 부서마다 열이 갈리던 것)', async () => {
    const d = join(dir, '정보줄');
    mkdirSync(d, { recursive: true });
    const depts: Array<[string, string[][]]> = [['총무과', [['1', '김가온', '엑셀 실무', '3'], ['2', '이나라', 'AI 활용', '2']]], ['기획예산과', [['1', '최라온', '예산 실무', '4']]]];
    const paths: string[] = [];
    for (const [dept, rows] of depts) {
      const p = join(d, `수요조사_${dept}.xlsx`);
      writeFileSync(p, await buildXlsx([{ name: 'Sheet1', merges: [{ r: 0, c: 0, rs: 1, cs: 4 }], rows: [['2026년 직무교육 수요조사', '', '', ''], [`부서명: ${dept}`, '', `작성자: 담당${dept}`, ''], ['연번', '성명', '희망 과정', '인원'], ...rows] }]));
      paths.push(p);
    }
    const r = await call('collect_gather', { paths, roster: ['총무과', '기획예산과'] });
    expect(r.columns.map((c: { label: string }) => c.label)).toEqual(['연번', '성명', '희망 과정', '인원']);
    expect(r.rows).toBe(3);
  }, 60_000);
});

describe('엑셀 고친 판', () => {
  it('첫 줄 사람이 바뀐 고친 판도 같은 부서 판으로 보아 나중 판만 합계에 넣는다 (2명 + 3명 = 7 로 더하던 것)', async () => {
    const d = join(dir, '엑셀판');
    mkdirSync(d, { recursive: true });
    const a = join(d, '신청명단_총무과.xlsx');
    const b = join(d, '신청명단_총무과_수정.xlsx');
    writeFileSync(a, await buildXlsx([{ name: '명단', rows: [['부서', '성명', '희망 과정', '인원'], ['총무과', '김가온', '엑셀 실무', '1'], ['총무과', '이나라', 'AI 활용', '1']] }]));
    writeFileSync(b, await buildXlsx([{ name: '명단', rows: [['부서', '성명', '희망 과정', '인원'], ['총무과', '박다온', '보고서 작성', '1'], ['총무과', '김가온', '엑셀 실무', '1'], ['총무과', '이나라', 'AI 활용', '1']] }]));
    const past = new Date(Date.now() - 3600_000);
    utimesSync(a, past, past);
    const r = await call('collect_gather', { paths: [a, b], roster: ['총무과'] });
    expect(r.columns.find((c: { label: string }) => c.label === '인원').total).toBe(3);
  }, 60_000);
});

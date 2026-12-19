/** 66차: 문서 수합
 *  H1 한글 명단 표의 머리가 두 줄(희망인원 > 남·여)이면 합친 칸 자리가 빈 글이라 명단으로 못 보고 사람 줄·숫자가 통째로 빠졌다
 *  H2 세로로 합친 숫자 칸(부서 3명을 합친 "신청 인원 3")을 아래 줄마다 채워 합계가 몇 배가 됐다
 *  M1 한글 제출물에 명단 표가 둘이면 가장 긴 표만 읽고 나머지를 말없이 버렸다
 *  M2 탭·세미콜론으로 나눈 CSV 를 쉼표로만 읽어 첫 자료 줄이 열 이름이 되고 그 부서가 빠졌다 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { readFileSync } from 'node:fs';
import { call, setupEnv } from './doc-helpers.js';
import { buildXlsx } from './fixtures/xlsx-build.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let n = 0;
const fresh = () => { const d = join(env.work, `c66-${n++}`); mkdirSync(d, { recursive: true }); return d; };
beforeAll(() => { env = setupEnv(); });
const totals = (r: { columns: Array<{ label: string; total?: number }> }) => Object.fromEntries(r.columns.filter((c) => c.total !== undefined).map((c) => [c.label, c.total]));
const hwpx = async (path: string, md: string) => { writeFileSync(path, Buffer.from(await markdownToHwpx(md))); return path; };

describe('66차 문서 수합', () => {
  it('H1 두 줄 머리(희망인원 > 남·여) 한글 명단도 사람 줄마다 읽는다', async () => {
    const d = fresh();
    const doc = (dept: string, people: Array<[string, number, number]>) => `# 교육 수요 조사서\n\n| 부서 | ${dept} | 담당자 | 담당${dept} |\n| --- | --- | --- | --- |\n\n<table><tr><th rowspan="2">연번</th><th rowspan="2">성명</th><th colspan="2">희망인원</th></tr><tr><th>남</th><th>여</th></tr>${people.map(([nm, m, f], i) => `<tr><td>${i + 1}</td><td>${nm}</td><td>${m}</td><td>${f}</td></tr>`).join('')}</table>\n`;
    const paths = [
      await hwpx(join(d, '수요조사_총무과.hwpx'), doc('총무과', [['홍길동', 2, 1], ['김철수', 3, 0], ['박영희', 1, 1]])),
      await hwpx(join(d, '수요조사_기획예산과.hwpx'), doc('기획예산과', [['이민수', 4, 2], ['최지우', 1, 0]])),
    ];
    const r = await call('collect_gather', { paths, roster: ['총무과', '기획예산과'], output_dir: d });
    expect(r.rows).toBe(5);
    expect(totals(r)).toMatchObject({ 남: 11, 여: 4 });
    expect(r.separate).toEqual([]);
  }, 30000);

  it('H2 세로로 합친 숫자 칸은 아래 줄에 채우지 않는다(부서 칸은 채운다)', async () => {
    const d = fresh();
    const p = join(d, '교육신청_취합.xlsx');
    writeFileSync(p, await buildXlsx([{ name: 'Sheet1', merges: ['A2:A4', 'B2:B4', 'A5:A6', 'B5:B6'], rows: [
      ['부서', '신청 인원', '성명', '직급'],
      ['총무과', 3, '홍길동', '주무관'], [null, null, '김철수', '주무관'], [null, null, '박영희', '팀장'],
      ['기획예산과', 2, '이민수', '주무관'], [null, null, '최지우', '주무관'],
    ] }]));
    const r = await call('collect_gather', { paths: [p], roster: ['총무과', '기획예산과'], output_dir: d });
    expect(totals(r)['신청 인원']).toBe(5);
    expect(r.status.map((s: { dept: string; submitted: boolean }) => [s.dept, s.submitted])).toEqual([['총무과', true], ['기획예산과', true]]);
  }, 30000);

  it('M1 머리가 같은 명단 표 둘은 이어 붙이고, 머리가 다른 표는 확인 사항에 적는다', async () => {
    const d = fresh();
    const table = (people: Array<[string, string, number]>) => `| 연번 | 성명 | 직급 | 희망인원 |\n| --- | --- | --- | --- |\n${people.map(([nm, g, k], i) => `| ${i + 1} | ${nm} | ${g} | ${k} |`).join('\n')}\n`;
    const other = '| 연번 | 과정 | 일시 | 장소 |\n| --- | --- | --- | --- |\n| 1 | 문서 실무 | 12. 3. | 3층 |\n| 2 | 보고서 | 12. 4. | 3층 |\n';
    const md = `# 교육 수요 조사서\n\n| 부서 | 총무과 | 담당자 | 홍길동 |\n| --- | --- | --- | --- |\n\n## 1. 본청\n\n${table([['홍길동', '주무관', 2], ['김철수', '주무관', 3], ['박영희', '팀장', 1]])}\n## 2. 사업소\n\n${table([['이민수', '주무관', 4], ['최지우', '주무관', 1]])}\n## 3. 과정\n\n${other}`;
    const p = await hwpx(join(d, '수요조사_총무과.hwpx'), md);
    const r = await call('collect_gather', { paths: [p], roster: ['총무과'], output_dir: d });
    expect(r.rows).toBe(5);
    expect(totals(r)['희망인원']).toBe(11);
    // 결과 엑셀의 확인 사항 칸에 적는다
    const book = await parse(new Uint8Array(readFileSync(r.output_path)).buffer as ArrayBuffer);
    expect(book.markdown).toMatch(/넣지 않은 표: "\d+번째 표"/);
  }, 30000);

  it('M2 탭으로 나눈 CSV 도 열을 맞춰 읽는다(칸 안 쉼표는 그대로)', async () => {
    const d = fresh();
    const tsv = join(d, '수요조사_총무과.csv');
    writeFileSync(tsv, '부서\t성명\t희망인원\t비고\n총무과\t홍길동\t3\t오전, 오후 가능\n총무과\t김철수\t2\t\n');
    const csv = join(d, '수요조사_기획예산과.csv');
    writeFileSync(csv, '부서,성명,희망인원,비고\n기획예산과,이영희,4,\n');
    const r = await call('collect_gather', { paths: [tsv, csv], roster: ['총무과', '기획예산과'], output_dir: d });
    expect(totals(r)['희망인원']).toBe(9);
    expect(r.failed).toEqual([]);
    const roster = await call('roster_read', { path: tsv });
    expect(roster.header).toEqual(['부서', '성명', '희망인원', '비고']);
    expect(roster.rows[0].cells[3]).toBe('오전, 오후 가능');
  }, 30000);
});

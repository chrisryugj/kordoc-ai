/** 45차 리뷰: 문서 수합
 *  명단 글머리·부서 열 · 제출처를 낸 부서로 오인 · 괄호로만 갈리는 부서·제1동 · 연번 없는 명단 표 · 이름 붙은 소계 · 이름 바꾼 앞 결과 ·
 *  판 표시 우선 · 두 팀 엑셀 · 뺀 판 값 비움 · 제목 줄 · 총괄 시트 · 빈 서식 · 줄표 칸 · 결과 이름의 방향 바꿈 글자 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { buildXlsx } from '../src/core/excel/xlsx.js';
import { matchDept, rosterFromText } from '../src/core/collect/dept.js';
import { safeFileName } from '../src/core/output/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let n = 0;
const fresh = () => { const d = join(env.work, `c45-${n++}`); mkdirSync(d, { recursive: true }); return d; };
const total = (r: { columns: Array<{ label: string; total?: number }> }, label: string) => r.columns.find((c) => c.label === label)?.total;
beforeAll(() => { env = setupEnv(); });

describe('45차: 명단·부서', () => {
  it('글머리(ㅇ·①·Ⅰ.·※·▶)를 떼고, 문서 문단 명단은 부서 끝말이 있는 줄만', () => {
    expect(rosterFromText('ㅇ 총무과\n① 기획예산과\nⅠ. 민원봉사과\n※ 복지정책과\n▶ 도시계획과')).toEqual(['총무과', '기획예산과', '민원봉사과', '복지정책과', '도시계획과']);
    expect(rosterFromText('제출 대상 부서\nㅇ 총무과\n※ 10. 20.까지 회신', true)).toEqual(['총무과']);
  });

  it('괄호로만 갈리는 같은 이름은 따로 두고, 명단 300개에서 자르지 않는다', () => {
    expect(rosterFromText('총무팀(가온1동)\n총무팀(가온2동)')).toEqual(['총무팀(가온1동)', '총무팀(가온2동)']);
    expect(rosterFromText('기획예산과(예산팀)')).toEqual(['기획예산과']);
    expect(rosterFromText(Array.from({ length: 350 }, (_, i) => `가온${i}과`).join('\n'))).toHaveLength(350);
  });

  it('명단 파일은 부서 이름 열을 고른다 (기관명·부서장·소속 인원 열이 아니라)', async () => {
    const d = fresh();
    for (const [name, head, rows] of [
      ['a.xlsx', ['기관명', '부서명', '담당자'], [['가온시', '총무과', '김가온'], ['가온시', '기획예산과', '이가온']]],
      ['b.xlsx', ['연번', '부서장', '부서명'], [['1', '김가온', '총무과'], ['2', '이가온', '기획예산과']]],
      ['c.xlsx', ['순번', '소속 인원', '부서명'], [['1', '3', '총무과'], ['2', '4', '기획예산과']]],
    ] as const) {
      writeFileSync(join(d, name), await buildXlsx([{ name: '명단', rows: [[...head], ...rows.map((r) => [...r])] }]));
      expect((await call('collect_roster', { path: join(d, name) })).names).toEqual(['총무과', '기획예산과']);
    }
  }, 60_000);

  it('부서 칸 안의 명단 이름, 제1동 표기, 제출처("총무과로 제출")는 건너뜀, 같은 자리면 온이름', () => {
    const roster = ['총무과', '복지정책과', '가온1동', '총무팀'];
    expect(matchDept(roster, { path: '', values: ['가온시 복지국 복지정책과'], text: '' }).dept).toBe('복지정책과');
    expect(matchDept(roster, { path: '/x/가온제1동 제출.hwpx', values: [], text: '' }).dept).toBe('가온1동');
    expect(matchDept(roster, { path: '/x/수요조사서.hwpx', values: [], text: '작성 완료 후 총무과로 제출 바랍니다. 작성 부서 복지정책과' }).dept).toBe('복지정책과');
    expect(matchDept(roster, { path: '/x/조사서.hwpx', values: [], text: '보건소 총무팀 담당' }).dept).toBe('총무팀');
  });
});

describe('45차: 모으기', () => {
  it('연번 없는 명단 표는 줄마다 한 행', async () => {
    const d = fresh();
    const p = join(d, '신청_총무과.hwpx');
    writeFileSync(p, Buffer.from(await markdownToHwpx('# 신청 명단\n\n| 성명 | 직급 | 희망과정 | 인원 |\n| --- | --- | --- | --- |\n| 김가온 | 주무관 | 엑셀 | 1 |\n| 이가온 | 주무관 | 한글 | 1 |\n| 박가온 | 팀장 | 엑셀 | 1 |\n')));
    const r = await call('collect_gather', { paths: [p], roster: ['총무과'], output_dir: join(d, 'out') });
    expect(r.rows).toBe(3);
    expect(total(r, '인원')).toBe(3);
  }, 60_000);

  it('이름 붙은 소계·누계 줄은 합계에서 빼고, 줄표 칸은 빈칸으로', async () => {
    const d = fresh();
    const p = join(d, '수요_총무과.csv');
    writeFileSync(p, '팀,희망인원\n인사팀,3\n총무팀,4\n교육팀,-\n총무과 소계,7\n누계,7\n');
    expect(total(await call('collect_gather', { paths: [p], roster: ['총무과'], output_dir: join(d, 'out') }), '희망인원')).toBe(7);
  }, 60_000);

  it('이름을 바꾼 앞 수합 결과는 제출물로 넣지 않는다', async () => {
    const d = fresh();
    const p = join(d, '수요_총무과.csv');
    writeFileSync(p, '부서,희망인원\n총무과,3\n');
    const first = await call('collect_gather', { paths: [p], roster: ['총무과'], output_dir: d });
    const renamed = join(d, '최종본 - 복사본.xlsx');
    copyFileSync(first.output_path, renamed);
    const r = await call('collect_gather', { paths: [p, renamed], roster: ['총무과'], output_dir: join(d, 'out2') });
    expect(r.skipped).toEqual([renamed]);
    expect(total(r, '희망인원')).toBe(3);
  }, 60_000);

  it('판 표시(_수정)가 시각보다 먼저이고, 뺀 판의 값은 비운다. 번호만 다른 두 팀 엑셀은 둘 다 센다', async () => {
    const d = fresh();
    const old = join(d, '명단_총무과.csv');
    const fixed = join(d, '명단_총무과_수정.csv');
    writeFileSync(old, '부서,주민등록번호,희망인원\n총무과,900101-1000000,3\n');
    writeFileSync(fixed, '부서,희망인원\n총무과,2\n');
    const early = new Date(Date.now() - 3_600_000);
    utimesSync(fixed, early, early);
    const r = await call('collect_gather', { paths: [old, fixed], roster: ['총무과'], output_dir: join(d, 'out') });
    expect(total(r, '희망인원')).toBe(2);
    const t1 = join(d, '팀명단_총무과_1.csv');
    const t2 = join(d, '팀명단_총무과_2.csv');
    writeFileSync(t1, '부서,팀,희망인원\n총무과,인사팀,3\n');
    writeFileSync(t2, '부서,팀,희망인원\n총무과,총무팀,4\n');
    expect(total(await call('collect_gather', { paths: [t1, t2], roster: ['총무과'], output_dir: join(d, 'out2') }), '희망인원')).toBe(7);
  }, 60_000);

  it('제목·단위 줄 아래 머리 줄, 총괄 시트는 건너뛰고, 빈 서식은 제출로 치지 않는다', async () => {
    const d = fresh();
    const a = join(d, '수요_총무과.xlsx');
    writeFileSync(a, await buildXlsx([
      { name: '총괄', rows: [['부서', '희망인원'], ['총무과', '7']] },
      { name: '인사팀', rows: [['2026년 하반기 교육 수요조사', '(단위: 명)'], ['부서', '희망인원'], ['총무과', '3']] },
      { name: '총무팀', rows: [['2026년 하반기 교육 수요조사', '(단위: 명)'], ['부서', '희망인원'], ['총무과', '4']] },
    ]));
    const empty = join(d, '수요_기획예산과.csv');
    writeFileSync(empty, '부서,희망인원\n');
    const r = await call('collect_gather', { paths: [a, empty], roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(total(r, '희망인원')).toBe(7);
    expect(r.missing).toEqual(['기획예산과']);
  }, 60_000);

  it('결과 이름에 글 방향 바꿈 글자를 넣지 않는다', () => {
    expect(safeFileName('수요조사‮slx.exe')).toBe('수요조사 slx.exe');
  });
});

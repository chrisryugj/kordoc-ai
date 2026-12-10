/** 54차 리뷰: 문서 수합
 *  COLLECT-USAGE 효과 집계가 모은 제출 파일 수가 아니라 엑셀 줄 수를 셈 (400명 명단 CSV 하나 = 400문서)
 *  COLLECT-FOLDER 부서 폴더마다 같은 이름으로 받은 제출물이 "부서 확인 필요"·미제출로 잡힘 (위 폴더 이름을 안 봄)
 *  COLLECT-STATUS 값을 하나도 옮기지 못한 문서만 낸 부서가 "제출 · 빈칸 0" */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { call, sample, setupEnv } from './doc-helpers.js';

type Status = { dept: string; submitted: boolean; check?: boolean; blanks: number; files: string[] };

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let n = 0;
const fresh = () => { const d = join(env.work, `c54-${n++}`); mkdirSync(d, { recursive: true }); return d; };
const collectCount = async () => (await call('usage_report', { range: 'month' })).items.find((i: { key: string }) => i.key === 'collect').count as number;
beforeAll(() => { env = setupEnv(); });

describe('54차: 문서 수합 효과 집계', () => {
  it('400명 명단 CSV 하나와 못 읽는 파일 하나를 모으면 문서 수합은 1문서로 센다', async () => {
    const d = fresh();
    const csv = join(d, '교육대상자명단_총무과.csv');
    writeFileSync(csv, ['부서,성명,직급,희망과정', ...Array.from({ length: 400 }, (_, i) => `총무과,가온${i + 1},주무관,문서 실무`)].join('\r\n'));
    const bad = join(d, '교육대상자명단_기획예산과.hwpx');
    writeFileSync(bad, 'not a zip');
    const before = await collectCount();
    const r = await call('collect_gather', { paths: [csv, bad], roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(r.rows).toBe(401);
    expect(r.submissions).toBe(1);
    expect(await collectCount() - before).toBe(1);
  }, 60_000);

  it('같은 부서가 고쳐 다시 낸 앞 판은 모은 제출 파일 수에서 뺀다', async () => {
    const d = fresh();
    const old = join(d, '수요조사_총무과.csv');
    writeFileSync(old, '부서,희망인원\r\n총무과,3\r\n');
    const fixed = join(d, '수요조사_총무과_최종.csv');
    writeFileSync(fixed, '부서,희망인원\r\n총무과,5\r\n');
    const r = await call('collect_gather', { paths: [old, fixed], roster: ['총무과'], output_dir: join(d, 'out') });
    expect(r.submissions).toBe(1);
  }, 60_000);
});

/** 부서마다 폴더를 만들고 같은 이름의 명단(부서 열 없음)을 받는다 */
const deptFolders = (root: string, name: string) => {
  for (const [dept, people] of [['총무과', ['이가람', '박하늘']], ['기획예산과', ['최누리']]] as const) {
    mkdirSync(join(root, dept), { recursive: true });
    writeFileSync(join(root, dept, name), ['성명,직급,희망과정', ...people.map((x) => `${x},주무관,문서 실무`)].join('\r\n'));
  }
};

describe('54차: 부서 폴더에 같은 이름으로 받은 제출물', () => {
  it('파일 이름에 부서가 없으면 위 폴더 이름으로 맞춘다 (미제출은 민원봉사과뿐)', async () => {
    const root = join(fresh(), '제출물');
    deptFolders(root, '교육대상자명단.csv');
    const files = (await call('scan_paths', { paths: [root] })).files.map((f: { path: string }) => f.path);
    const r = await call('collect_gather', { paths: files, roster: ['총무과', '기획예산과', '민원봉사과'], output_dir: join(root, '..', 'out') });
    expect(r.missing).toEqual(['민원봉사과']);
    const st = (dept: string) => (r.status as Status[]).find((s) => s.dept === dept)!;
    expect(st('총무과').submitted).toBe(true);
    // 같은 이름 파일은 제출 파일 칸에 폴더부터의 경로로 (이름만이면 두 줄 다 "교육대상자명단.csv")
    expect(st('총무과').files).toEqual([join('총무과', '교육대상자명단.csv')]);
    expect(st('기획예산과').files).toEqual([join('기획예산과', '교육대상자명단.csv')]);
  }, 60_000);

  it('명단이 없어도 위 폴더 이름을 부서로 짐작한다', async () => {
    const root = join(fresh(), '제출물');
    deptFolders(root, '명단.csv');
    const files = (await call('scan_paths', { paths: [root] })).files.map((f: { path: string }) => f.path);
    const r = await call('collect_gather', { paths: files, output_dir: join(root, '..', 'out') });
    expect((r.status as Status[]).map((s) => s.dept).sort()).toEqual(['기획예산과', '총무과']);
  }, 60_000);

  it('모든 파일이 든 공통 위 폴더의 이름은 부서로 보지 않는다 (모으는 부서의 폴더)', async () => {
    const root = join(fresh(), '총무과 수합자료');
    mkdirSync(root, { recursive: true });
    const a = join(root, '명단 1.csv');
    const b = join(root, '명단 2.csv');
    writeFileSync(a, '성명,직급\r\n이가람,주무관\r\n');
    writeFileSync(b, '성명,직급\r\n최누리,주무관\r\n');
    const r = await call('collect_gather', { paths: [a, b], roster: ['총무과', '기획예산과'], output_dir: join(root, '..', 'out') });
    expect(r.missing).toEqual(['총무과', '기획예산과']);
  }, 60_000);
});

describe('54차: 따로 볼 문서만 낸 부서의 제출 현황', () => {
  it('"제출 · 빈칸 0"이 아니라 "따로 확인"으로 적고, 낸 것이 있으니 독촉 글에는 넣지 않는다', async () => {
    const d = fresh();
    const paths = ['총무과', '기획예산과'].map((x) => { const p = join(d, `교육수요조사서_${x}.hwpx`); copyFileSync(sample(`취합/교육수요조사서_${x}.hwpx`), p); return p; });
    const other = join(d, '교육수요조사서_민원봉사과.hwpx');
    writeFileSync(other, Buffer.from(await markdownToHwpx('# 교육 수요 의견\n\n민원봉사과는 서식 없이 의견만 드립니다. 희망 인원은 5명입니다.')));
    const r = await call('collect_gather', { paths: [...paths, other], roster: ['총무과', '기획예산과', '민원봉사과'], output_dir: join(d, 'out') });
    const s = (r.status as Status[]).find((x) => x.dept === '민원봉사과')!;
    expect(s.submitted).toBe(false);
    expect(s.check).toBe(true);
    expect(r.missing).toEqual([]);
    expect(r.submissions).toBe(2);
    // 엑셀 "제출 현황" 시트도 같은 말 (빈칸 수 칸은 비움)
    const got = await parse(readFileSync(r.output_path));
    if (!got.success) throw new Error(got.error);
    expect(got.markdown).toMatch(/민원봉사과\s*\|\s*따로 확인/);
  }, 60_000);
});

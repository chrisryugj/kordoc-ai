/** 연번만 미리 적어 둔 명단 서식(1~5 번 줄 가운데 두 줄만 채움)의 빈 줄을 사람 줄로 읽던 것.
 *  문서 수합은 연번만 든 줄을 결과에 넣고 빈칸으로 셌고, 명부 여러 장 만들기는 연번만 적힌 문서를 만들었다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { buildXlsx } from '../src/core/excel/xlsx.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

async function sheet(path: string): Promise<string[][]> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  return [...xml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map((rm) => [...rm[1].matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map((m) => /<t[^>]*>([\s\S]*?)<\/t>/.exec(m[1] ?? '')?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(m[1] ?? '')?.[1] ?? ''));
}
const hwpx = async (p: string, md: string) => writeFileSync(p, Buffer.from(await markdownToHwpx(md, {})));
const ROSTER = ['총무과', '세무과', '기획예산과', '민원봉사과'];

describe('연번만 든 줄', () => {
  it('문서 수합: 연번만 든 줄은 결과에 넣지 않고 빈칸으로 세지 않는다', async () => {
    const dir = join(env.work, 'collect'); mkdirSync(dir, { recursive: true });
    const a = join(dir, '교육대상자_총무과.hwpx'); const b = join(dir, '교육대상자_세무과.hwpx');
    const list = (rows: string[]) => `# 교육 대상자 명단\n\n| 연번 | 성명 | 직급 | 연락처 |\n| --- | --- | --- | --- |\n${rows.join('\n')}\n`;
    await hwpx(a, list(['| 1 | 김가온 | 주무관 | 010-1111-2222 |', '| 2 | 이한결 | 팀장 | 010-3333-4444 |', '| 3 |  |  |  |', '| 4 |  |  |  |', '| 5 |  |  |  |']));
    await hwpx(b, list(['| 1 | 박하늘 | 주무관 | 010-5555-6666 |', '| 2 |  |  |  |', '| 3 |  |  |  |']));
    const x = join(dir, '교육대상자_기획예산과.xlsx');
    writeFileSync(x, await buildXlsx([{ name: '명단', rows: [['연번', '성명', '직급', '연락처'], ['1', '최바다', '주무관', '010-7777-8888'], ['2', '', '', ''], ['3', '', '', '']] }]));
    // 연번만 적힌 빈 서식을 그대로 낸 부서는 제출이 아니다
    const e = join(dir, '교육대상자_민원봉사과.hwpx');
    await hwpx(e, list(['| 1 |  |  |  |', '| 2 |  |  |  |', '| 3 |  |  |  |']));
    const r = await call('collect_gather', { paths: [a, b, x, e], roster: ROSTER });
    const rows = await sheet(r.output_path);
    const name = rows[0].indexOf('성명');
    expect(rows.filter((row) => row[1] === '총무과').map((row) => row[name])).toEqual(['김가온', '이한결']);
    expect(rows.filter((row) => row[1] === '세무과').map((row) => row[name])).toEqual(['박하늘']);
    expect(rows.filter((row) => row[1] === '기획예산과').map((row) => row[name])).toEqual(['최바다']);
    expect(r.blanks).toBe(0);
    expect(r.status.find((s: { dept: string }) => s.dept === '총무과')).toMatchObject({ submitted: true, blanks: 0 });
    expect(r.status.find((s: { dept: string }) => s.dept === '민원봉사과')).toMatchObject({ submitted: false });
    expect(r.separate.map((s: { path: string }) => basename(s.path))).toEqual(['교육대상자_민원봉사과.hwpx']);
  });

  it('명부 여러 장 만들기: 연번만 든 줄로 문서를 만들지 않는다', async () => {
    const data = join(env.work, '명부.xlsx');
    writeFileSync(data, await buildXlsx([{ name: '명부', rows: [['연번', '성명', '소속', '연락처'], ['1', '김가온', '총무과', '010-1111-2222'], ['2', '이한결', '세무과', '010-3333-4444'], ['3', '', '', ''], ['4', '', '', '']] }]));
    const form = join(env.work, '통지서.hwpx');
    await hwpx(form, '# 통지서\n\n| 항목 | 내용 |\n| --- | --- |\n| 연번 |   |\n| 성명 |   |\n| 소속 |   |\n| 연락처 |   |\n');
    const plan = await call('mail_merge_plan', { template_path: form, data_path: data });
    expect(plan.rows).toBe(2);
    const r = await call('mail_merge', { template_path: form, data_path: data, name_column: '성명' });
    expect(r.outputs.map((p: string) => basename(p))).toEqual(['김가온.hwpx', '이한결.hwpx']);
    expect(r.failed).toEqual([]);
    const made = await parse(readFileSync(r.outputs[1]));
    expect(made.success && made.markdown).toContain('| 연번 | 2 |');
  });
});

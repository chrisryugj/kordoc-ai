/** 문서 수합: 같은 부서가 다시 낸 판 가리기에서 이름에 적힌 차례(v2·v3, 날짜, 수정2)를 보지 않던 것.
 *  판 표시 순위가 같으면 수정 시각만 보아, 새 판을 먼저 내려받았거나 시각이 같으면 옛 판의 값이 합계에 들어갔다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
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
const form = async (p: string, dept: string, person: string, n: string) => writeFileSync(p, Buffer.from(await markdownToHwpx(`# 교육 수요 조사서\n\n| 항목 | 내용 |\n| --- | --- |\n| 부서명 | ${dept} |\n| 담당자 | ${person} |\n| 희망 인원 | ${n} |\n| 희망 과정 | 엑셀 기초 |\n`, {})));
const at = (p: string, t: number) => utimesSync(p, new Date(t), new Date(t));
const T = Date.UTC(2026, 11, 1);
const ROSTER = ['총무과', '세무과'];
const total = (r: { columns: Array<{ label: string; total?: number }> }) => r.columns.find((c) => c.label === '희망 인원')?.total;
/** 합계에 넣은 총무과 줄의 파일 이름 */
const kept = async (out: string) => (await sheet(out)).filter((x) => x[1] === '총무과' && x[3] === '김가온').map((x) => x[0]);

describe('문서 수합: 이름에 적힌 판 차례', () => {
  it('v3 를 v2 보다 먼저 내려받았어도 v3 를 넣는다', async () => {
    const dir = join(env.work, 'v'); mkdirSync(dir, { recursive: true });
    const v2 = join(dir, '조사서_총무과_v2.hwpx'); const v3 = join(dir, '조사서_총무과_v3.hwpx'); const o = join(dir, '조사서_세무과.hwpx');
    await form(v2, '총무과', '김가온', '5'); await form(v3, '총무과', '김가온', '7'); await form(o, '세무과', '박하늘', '2');
    at(v3, T); at(v2, T + 3_600_000);
    const r = await call('collect_gather', { paths: [v2, v3, o], roster: ROSTER });
    expect(await kept(r.output_path)).toEqual(['조사서_총무과_v3.hwpx']);
    expect(total(r)).toBe(9);
  });

  it('이름의 날짜가 늦은 판을 넣는다 (v1.10 은 v1.9 보다 뒤)', async () => {
    const dir = join(env.work, 'd'); mkdirSync(dir, { recursive: true });
    const a = join(dir, '조사서_총무과_261201.hwpx'); const b = join(dir, '조사서_총무과_261215.hwpx');
    await form(a, '총무과', '김가온', '5'); await form(b, '총무과', '김가온', '7');
    at(b, T); at(a, T + 3_600_000);
    const r = await call('collect_gather', { paths: [a, b], roster: ROSTER });
    expect(await kept(r.output_path)).toEqual(['조사서_총무과_261215.hwpx']);
    expect(total(r)).toBe(7);

    const dir2 = join(env.work, 'd2'); mkdirSync(dir2, { recursive: true });
    const c = join(dir2, '조사서_총무과_v1.9.hwpx'); const d = join(dir2, '조사서_총무과_v1.10.hwpx');
    await form(c, '총무과', '김가온', '5'); await form(d, '총무과', '김가온', '7');
    at(d, T); at(c, T + 3_600_000);
    const r2 = await call('collect_gather', { paths: [c, d], roster: ROSTER });
    expect(await kept(r2.output_path)).toEqual(['조사서_총무과_v1.10.hwpx']);
  });

  it('수정 시각이 같으면 넣은 차례와 상관없이 수정2 를 넣는다', async () => {
    const dir = join(env.work, 'w'); mkdirSync(dir, { recursive: true });
    const a = join(dir, '조사서_총무과_수정.hwpx'); const b = join(dir, '조사서_총무과_수정2.hwpx'); const c = join(dir, '조사서_총무과.hwpx');
    await form(c, '총무과', '김가온', '3'); await form(a, '총무과', '김가온', '5'); await form(b, '총무과', '김가온', '7');
    for (const p of [a, b, c]) at(p, T);
    for (const paths of [[a, b, c], [c, b, a], [b, a, c]]) {
      const r = await call('collect_gather', { paths, roster: ROSTER });
      expect(await kept(r.output_path)).toEqual(['조사서_총무과_수정2.hwpx']);
      expect(total(r)).toBe(7);
    }
  });

  it('엑셀 명단도 v3 를 넣는다', async () => {
    const dir = join(env.work, 'x'); mkdirSync(dir, { recursive: true });
    const mk = async (p: string, rows: string[][]) => writeFileSync(p, await buildXlsx([{ name: '명단', rows: [['부서', '성명', '희망 인원'], ...rows] }]));
    const a = join(dir, '명단_총무과.xlsx'); const b = join(dir, '명단_총무과_v2.xlsx'); const c = join(dir, '명단_총무과_v3.xlsx');
    await mk(a, [['총무과', '김가온', '1'], ['총무과', '이한결', '1']]);
    await mk(b, [['총무과', '김가온', '2'], ['총무과', '이한결', '2']]);
    await mk(c, [['총무과', '김가온', '3'], ['총무과', '이한결', '3'], ['총무과', '박하늘', '3']]);
    at(c, T); at(b, T + 1000); at(a, T + 2000);
    const r = await call('collect_gather', { paths: [a, b, c], roster: ROSTER });
    expect(total(r)).toBe(9);
  });
});

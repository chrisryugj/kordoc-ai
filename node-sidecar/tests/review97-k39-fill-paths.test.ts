/** kordoc 채우기를 부르는 길은 모두 한 곳(fill/worker.ts fillRaw)을 지난다: 큰 표가 든 서식이면 어느 길이나 작업자에서 채운다 (97차 k39)
 *
 *  7회차는 양식 채우기(fillGuarded) 한 길만 작업자로 보냈다. 명부 짝 미리보기의 거절된 열 다시 채워 보기·지출조서의 표 밖 칸·
 *  PDF 만들기의 빈 누름틀 비우기는 kordoc fillHwpx 를 엔진 스레드에서 바로 불러, 1만 행 표(칸 6만 개, XML 33MB) 서식에 호출 하나가
 *  엔진을 11~12초 멈췄다(2만 행이면 약 40초, 멈춤 감시는 120초). 시간이 아니라 구조로 본다: fillHwpx 가 어느 잡 안에서 불렸는지 */

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { setupEnv } from './doc-helpers.js';

const where = new AsyncLocalStorage<string>();
const events: string[] = [];

// 작업자 잡은 시험에서 같은 스레드에서 돈다: 어느 잡 안에서 불렸는지만 적는다
vi.mock('../src/infra/worker.js', async (orig) => {
  const real = await orig<typeof import('../src/infra/worker.js')>();
  return { ...real, runJob: ((kind: string, data: unknown, opts?: never) => where.run(kind, () => real.runJob(kind, data, opts))) as typeof real.runJob };
});
vi.mock('kordoc', async (orig) => {
  const real = await orig<typeof import('kordoc')>();
  return {
    ...real,
    fillHwpx: (async (...a: Parameters<typeof real.fillHwpx>) => { events.push(`fill@${where.getStore() ?? '엔진'}`); return real.fillHwpx(...a); }) as typeof real.fillHwpx,
  };
});

const { FILL_TUNING } = await import('../src/core/fill/worker.js');
const { mailMergePlan } = await import('../src/core/template/index.js');
const { receiptReport } = await import('../src/core/receipt/report.js');
const { blankGuides } = await import('../src/core/export/index.js');
const kordoc = await vi.importActual<typeof import('kordoc')>('kordoc');

const env = setupEnv();
const REAL = { ...FILL_TUNING };
/** 이 문서를 큰 표 서식으로 보게 문턱을 낮춘다 (작업자는 바로 놓는다) */
const lower = () => Object.assign(FILL_TUNING, { cells: 0, minXml: 0, holdMs: 5 });
/** ZIP 에 든 파일들의 이름과 내용. 두 번 만든 결과는 이것으로 견준다: ZIP 에는 만든 시각이 찍혀, 느린 CI 에서 초가 넘어가면 바이트가 다르다 */
const inside = async (zip: Uint8Array) => Promise.all(Object.values((await JSZip.loadAsync(zip)).files).map(async (f) => [f.name, await f.async('base64')]));
const offEngine = () => events.filter((e) => e.startsWith('fill@') && e.endsWith('@엔진'));
let roster = '';
let grid = '';

beforeAll(async () => {
  // 같은 이름 칸이 두 줄에 있는 서식: 명부의 "성명" 열은 같은 이름 칸이 여러 곳이라 거절된다
  grid = join(env.work, '위임장.hwpx');
  writeFileSync(grid, Buffer.from(await kordoc.markdownToHwpx(['# 위임장', '', '| 구분 | 성명 | 연락처 |', '| --- | --- | --- |', '| 위임인 |  |  |', '', '| 성명 |  | 주소 |  |', '| --- | --- | --- | --- |', '| 성명 |  | 비고 |  |', ''].join('\n'))));
  roster = join(env.work, '명부.csv');
  writeFileSync(roster, '성명,주소\n김가온,가온시 한빛로 1\n이나래,가온시 한빛로 2\n박다온,가온시 한빛로 3\n');
});
beforeEach(async () => { await new Promise((r) => setTimeout(r, 150)); Object.assign(FILL_TUNING, REAL); events.length = 0; });

describe('kordoc 채우기를 바로 부르던 길도 큰 표 서식은 작업자에서', () => {
  it('명부 짝 미리보기: 같은 이름 칸이 여러 곳이라 거절된 열을 다시 채워 보는 것도 작업자에서', async () => {
    lower();
    const plan = await mailMergePlan({ template_path: grid, data_path: roster });
    expect(plan.rejected).toContain('성명');
    expect(offEngine()).toEqual([]);
  }, 60_000);

  it('지출조서: 고른 서식의 표 밖 칸 채우기도 작업자에서', async () => {
    const form = join(env.work, '지급조서.hwpx');
    writeFileSync(form, Buffer.from(await kordoc.markdownToHwpx(['# 지급조서', '', '| 작성일 |  | 지급총액 |  |', '| --- | --- | --- | --- |', '', '| 연번 | 지급일자 | 지급처 | 지급액 |', '| --- | --- | --- | --- |', '| 1 |  |  |  |', '| 합계 |  |  |  |', ''].join('\n'))));
    const rows = [{ date: '2026-12-01', vendor: '가온문구', brn: '', purpose: '사무용품', amount: '12000', payment: '카드' }];
    const normal = await receiptReport({ rows, form_path: form, output_dir: join(env.out, 'k39-a') }, new AbortController().signal);
    expect(offEngine().length).toBeGreaterThan(0);
    events.length = 0;
    lower();
    const big = await receiptReport({ rows, form_path: form, output_dir: join(env.out, 'k39-b') }, new AbortController().signal);
    expect(events.length).toBeGreaterThan(0);
    expect(offEngine()).toEqual([]);
    expect(big.warnings).toEqual(normal.warnings);
    expect(await inside(readFileSync(big.output_path!))).toEqual(await inside(readFileSync(normal.output_path!)));
  }, 60_000);

  it('PDF 만들기의 빈 누름틀 비우기도 작업자에서 (결과는 같다)', async () => {
    const buf = kordoc.readBuiltinTemplate(kordoc.resolveBuiltinTemplate('gian')!);
    const normal = await blankGuides(new Uint8Array(buf));
    expect(offEngine().length).toBe(1);
    events.length = 0;
    lower();
    const big = await blankGuides(new Uint8Array(buf));
    expect(events).toEqual(['fill@hwpx-fill']);
    expect(await inside(big)).toEqual(await inside(normal));
  }, 60_000);
});

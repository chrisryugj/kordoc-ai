/** 큰 표가 든 서식의 kordoc 채우기는 풀린 XML 이 30MB 아래여도 작업자에서 한다 (97차 k39)
 *
 *  kordoc fillHwpx 는 부를 때마다 표의 칸마다 그 표의 모든 칸을 다시 훑는다(칸 수의 제곱: 칸 2만 1천 개 1.1초 · 3만 개 2.1초 · 12만 개 약 40초).
 *  - 7회차는 풀린 XML 30MB 부터만 작업자로 보내, 5천 행 표(칸 3만 개, XML 17MB) 서식의 양식 채우기가 호출마다 엔진을 2초씩 멈췄다
 *    (명부 짝 미리보기 4.8초). 문턱을 표의 칸 수(2만 개)로도 잡는다.
 *  - 작업자는 호출마다 새로 띄우지 않고 하나를 차례로 쓴다(명부 여러 장은 장마다 부른다).
 *  시간 문턱이 아니라 구조로 본다: kordoc fillHwpx 가 어느 잡 안에서 불렸는지 */

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sample, setupEnv } from './doc-helpers.js';

const where = new AsyncLocalStorage<string>();
const events: string[] = [];
const jobs: string[] = [];

const state = { xmlBytes: 0 };
vi.mock('../src/core/files/zip-read.js', async (orig) => {
  const real = await orig<typeof import('../src/core/files/zip-read.js')>();
  return { ...real, zipXmlBytes: (b: Uint8Array) => state.xmlBytes || real.zipXmlBytes(b) };
});
// 작업자 잡은 시험에서 같은 스레드에서 돈다: 어느 잡 안에서 불렸는지, 잡을 몇 번 띄웠는지만 적는다
vi.mock('../src/infra/worker.js', async (orig) => {
  const real = await orig<typeof import('../src/infra/worker.js')>();
  return { ...real, runJob: ((kind: string, data: unknown, opts?: never) => { jobs.push(kind); return where.run(kind, () => real.runJob(kind, data, opts)); }) as typeof real.runJob };
});
vi.mock('kordoc', async (orig) => {
  const real = await orig<typeof import('kordoc')>();
  return {
    ...real,
    fillHwpx: (async (...a: Parameters<typeof real.fillHwpx>) => { events.push(`fill@${where.getStore() ?? '엔진'}`); return real.fillHwpx(...a); }) as typeof real.fillHwpx,
  };
});

const { FILL_TUNING, tableLoad, fillRaw } = await import('../src/core/fill/worker.js');
const { formFill } = await import('../src/core/fill/index.js');
const { mailMerge } = await import('../src/core/template/index.js');
const kordoc = await vi.importActual<typeof import('kordoc')>('kordoc');

const env = setupEnv();
const FORM = sample('3-민원서류_정보공개 청구서.hwpx');
const REAL = { ...FILL_TUNING };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
/** 이 문서를 큰 표 서식으로 보게 문턱을 낮춘다 (작업자는 바로 놓는다) */
const lower = () => Object.assign(FILL_TUNING, { cells: 0, minXml: 0, holdMs: 5 });
const offEngine = () => events.filter((e) => e.startsWith('fill@') && e.endsWith('@엔진'));
let roster = '';
let grid = '';

beforeAll(async () => {
  grid = join(env.work, '위임장.hwpx');
  writeFileSync(grid, Buffer.from(await kordoc.markdownToHwpx(['# 위임장', '', '| 구분 | 성명 | 연락처 |', '| --- | --- | --- |', '| 위임인 |  |  |', '', '| 성명 |  | 주소 |  |', '| --- | --- | --- | --- |', '| 성명 |  | 비고 |  |', ''].join('\n'))));
  roster = join(env.work, '명부.csv');
  writeFileSync(roster, '주소,비고\n가온시 한빛로 1,가\n가온시 한빛로 2,나\n가온시 한빛로 3,다\n');
});
beforeEach(async () => { await sleep(150); Object.assign(FILL_TUNING, REAL); state.xmlBytes = 0; events.length = 0; jobs.length = 0; });

describe('표의 칸 수 세기', () => {
  it('표마다 칸 수를 세어 제곱을 더한다 (칸 안의 표는 따로)', () => {
    const tc = '<hp:tc name=""><hp:subList><hp:p><hp:run/></hp:p></hp:subList></hp:tc>';
    expect(tableLoad(`<hs:sec><hp:p><hp:run><hp:tbl rowCnt="1">${`<hp:tr>${tc.repeat(3)}</hp:tr>`.repeat(2)}</hp:tbl></hp:run></hp:p></hs:sec>`)).toBe(36);
    const inner = `<hp:tbl><hp:tr>${tc.repeat(2)}</hp:tr></hp:tbl>`;
    expect(tableLoad(`<hp:tbl><hp:tr><hp:tc><hp:subList><hp:p><hp:run>${inner}</hp:run></hp:p></hp:subList></hp:tc>${tc}</hp:tr></hp:tbl><hp:tbl><hp:tr>${tc}</hp:tr></hp:tbl>`)).toBe(4 + 4 + 1);
    // 이름이 tc·tbl 로 시작하는 다른 요소는 세지 않는다
    expect(tableLoad('<hp:tbl><hp:tcPr/><hp:tblPr/><hp:tr><hp:tc/></hp:tr></hp:tbl>')).toBe(1);
    expect(tableLoad('<hs:sec><hp:p/></hs:sec>')).toBe(0);
  });

  it('기본 문턱은 한 표의 칸 2만 개다 (그 아래는 엔진 스레드에서 바로)', () => {
    expect(REAL.cells).toBe(20_000);
  });
});

describe('큰 표 서식의 채우기는 작업자에서', () => {
  it('보통 서식은 어느 길이나 엔진 스레드에서 채운다 (작업자를 띄우지 않는다)', async () => {
    const r = await formFill({ input_path: FORM, values: { '청구인 성명': '김가온' }, dry_run: true });
    expect(r.filled.length).toBe(1);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e === 'fill@엔진')).toBe(true);
    expect(jobs).toEqual([]);
  }, 60_000);

  it('풀린 XML 이 30MB 아래여도 표의 칸이 문턱을 넘으면 작업자에서 채우고, 결과는 엔진 스레드에서 채운 것과 바이트까지 같다', async () => {
    const values = { '청구인 성명': '김가온', '주소': '가온시 시청로 1' };
    const normal = await formFill({ input_path: FORM, values, dry_run: true, include_doc: true });
    expect(offEngine().length).toBeGreaterThan(0);
    events.length = 0;
    lower();
    const big = await formFill({ input_path: FORM, values, dry_run: true, include_doc: true });
    expect(events.length).toBeGreaterThan(0);
    expect(offEngine()).toEqual([]);
    expect(big).toEqual(normal);
    expect(big.doc_b64).toBe(normal.doc_b64);
  }, 60_000);

  it('작업자는 호출마다 띄우지 않고 하나를 차례로 쓴다 (명부 여러 장: 미리보기와 세 장에 한 번)', async () => {
    lower();
    FILL_TUNING.holdMs = 10_000;
    const r = await mailMerge({ template_path: grid, data_path: roster, output_dir: join(env.out, 'k39-merge') }, new AbortController().signal);
    expect(r.outputs.length).toBe(3);
    expect(events.length).toBeGreaterThan(3);
    expect(offEngine()).toEqual([]);
    expect(jobs.filter((j) => j === 'hwpx-fill')).toEqual(['hwpx-fill']);
    // 쉬면 작업자를 놓는다 (메모리를 함께 놓는다): 다음 채우기는 새로 띄운다
    FILL_TUNING.holdMs = 5;
    await fillRaw(ab(readFileSync(grid)), { 비고: '가' });
    expect(jobs.filter((j) => j === 'hwpx-fill').length).toBe(1);
    await sleep(250);
    await fillRaw(ab(readFileSync(grid)), { 비고: '나' });
    expect(jobs.filter((j) => j === 'hwpx-fill').length).toBe(2);
  }, 120_000);

  it('풀린 XML 30MB 부터는 들고 있지 않고 답마다 작업자를 끝낸다 (호출 하나가 1GB 를 넘어 채운 뒤 읽기와 겹친다)', async () => {
    state.xmlBytes = 31 * 1024 * 1024;
    FILL_TUNING.holdMs = 10_000;
    const r = await formFill({ input_path: FORM, values: { '청구인 성명': '김가온', '주소': '가온시 시청로 1' }, dry_run: true });
    expect(r.filled.length).toBe(2);
    expect(events.length).toBeGreaterThan(0);
    expect(offEngine()).toEqual([]);
    expect(jobs.filter((j) => j === 'hwpx-fill').length).toBe(events.length);
  }, 60_000);
});

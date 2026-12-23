/** 쪽 수 어림(tooBigForRhwp): 큰 문서(풀린 XML 30MB~)는 작업자에서 읽는다 (97차 k24)
 *
 *  쪽 찾기·결재 전 점검·미리보기·나란히 비교·PDF 로 저장·합치기가 문서를 열기 전에 쪽 수를 어림하는데, 여기서 kordoc parse 를
 *  엔진 스레드에서 바로 불러 2만 행 표 HWPX(1.6MB, XML 66MB)에 엔진이 1.3~3.6초 멈췄다(같은 문서의 본문 읽기는 이미 작업자였다).
 *  작업자 길(runJob)은 가짜로 바꿔 불렸는지만 본다 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';

/** 작업자가 읽어 준 것으로 칠 값: 쪽을 센 5,000쪽 문서 */
const FROM_WORKER = { success: true, fileType: 'hwpx', markdown: '', blocks: [], metadata: { pageCount: 5000, pageMode: 'layout' } };
const runJob = vi.fn((_kind: string, _data: unknown) => ({
  result: Promise.resolve(FROM_WORKER),
  next() {},
  stop() {},
}));
vi.mock('../src/infra/worker.js', () => ({ registerJob: vi.fn(), runJob: (kind: string, data: unknown) => runJob(kind, data), setWorkerEntry: vi.fn() }));

import { tooBigForRhwp } from '../src/core/render/rhwp.js';
import { sample } from './doc-helpers.js';

/** 구역 XML 을 빈칸으로 mb 만큼 불린 HWPX (압축하면 몇십 KB) */
async function doc(mb: number): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx')));
  const x = await zip.file('Contents/section0.xml')!.async('string');
  zip.file('Contents/section0.xml', x + ' '.repeat(mb * 1024 * 1024));
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

beforeEach(() => runJob.mockClear());

describe('쪽 수 어림: 큰 문서는 작업자에서 읽는다', () => {
  it('풀린 XML 이 30MB 넘는 HWPX 는 작업자(parse 잡)가 읽은 결과로 어림한다', async () => {
    const big = await doc(31);
    expect(big.length).toBeLessThan(1024 * 1024);
    expect(await tooBigForRhwp(big)).toBe(5000);
    expect(runJob).toHaveBeenCalledTimes(1);
    expect(runJob.mock.calls[0][0]).toBe('parse');
  }, 60_000);

  it('보통 크기 HWPX 는 그대로 엔진 스레드에서 읽는다 (한 쪽 공문은 rhwp 로 열 수 있다)', async () => {
    expect(await tooBigForRhwp(await doc(0))).toBeNull();
    expect(runJob).not.toHaveBeenCalled();
  }, 60_000);
});

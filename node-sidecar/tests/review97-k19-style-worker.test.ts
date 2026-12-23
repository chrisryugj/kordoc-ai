/** 서식 읽기(견본에서 서식 뽑기·우리 서식으로 맞추기): 큰 문서(풀린 XML 8MB~)는 작업자에서 (97차 k19)
 *
 *  2만 행 표 HWPX(1.6MB, XML 66MB)의 구역을 엔진 스레드에서 DOM 으로 세워 엔진이 4.2초 멈추고 RSS 4.0GB 가 끝난 뒤에도 남았다.
 *  작업자 길(runJob)은 가짜로 바꿔 불렸는지만 본다(시간 문턱은 CI 에서 흔들린다) */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';

/** 작업자가 돌려준 것으로 칠 값 (부른 쪽이 이것을 그대로 받았는지 본다) */
const FROM_WORKER = { paras: [], tables: [] };
const runJob = vi.fn((_kind: string, _data: unknown) => ({
  result: Promise.resolve(FROM_WORKER),
  next() {},
  stop() {},
}));
vi.mock('../src/infra/worker.js', () => ({ registerJob: vi.fn(), runJob: (kind: string, data: unknown) => runJob(kind, data), setWorkerEntry: vi.fn() }));

import { readHwpx } from '../src/core/style/hwpx-read.js';
import { DOM_WORKER_XML_BYTES } from '../src/core/files/zip-read.js';
import { sample } from './doc-helpers.js';

/** 구역 XML 을 빈칸으로 mb 만큼 불린 HWPX (압축하면 몇십 KB) */
async function doc(mb: number): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx')));
  const x = await zip.file('Contents/section0.xml')!.async('string');
  zip.file('Contents/section0.xml', x + ' '.repeat(mb * 1024 * 1024));
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

beforeEach(() => runJob.mockClear());

describe('서식 읽기: 큰 문서는 작업자에서', () => {
  it('풀린 XML 이 8MB 넘는 HWPX 는 작업자에서 읽는다', async () => {
    const big = await doc(Math.ceil(DOM_WORKER_XML_BYTES / 1024 / 1024) + 1);
    expect(await readHwpx(big)).toBe(FROM_WORKER);
    expect(runJob).toHaveBeenCalledTimes(1);
    expect(runJob.mock.calls[0][0]).toBe('hwpx-style-read');
  }, 30_000);

  it('보통 크기 HWPX 는 그대로 엔진 스레드에서 읽는다', async () => {
    const d = await readHwpx(await doc(0));
    expect(runJob).not.toHaveBeenCalled();
    expect(d.paras.length).toBeGreaterThan(0);
  }, 30_000);
});

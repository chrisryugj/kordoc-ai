/** 한글 나누기: 큰 문서(풀린 XML 8MB~)는 작업자에서, 나눌 곳이 없으면 구역을 DOM 으로 세우지 않고 (97차 k19)
 *
 *  2만 행 표 HWPX(1.6MB, XML 66MB)를 엔진 스레드에서 DOM 으로 세워, 쪽 나눔 한 곳을 나누다 14초 멈춘 뒤 엔진이 통째로 죽었고
 *  (힙 바닥, SIGABRT) "나눌 곳이 없습니다" 한 줄에도 4.4초·RSS 2.7GB 였다.
 *  작업자 길(runJob)은 가짜로 바꿔 불렸는지만 본다(시간 문턱은 CI 에서 흔들린다) */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';

/** 작업자가 돌려준 것으로 칠 값 (부른 쪽이 이것을 그대로 받았는지 본다) */
const FROM_WORKER = { parts: [], titles: [], sections: 0, pageBreaks: 0 };
const runJob = vi.fn((_kind: string, _data: unknown) => ({
  result: Promise.resolve(FROM_WORKER),
  next() {},
  stop() {},
}));
vi.mock('../src/infra/worker.js', () => ({ registerJob: vi.fn(), runJob: (kind: string, data: unknown) => runJob(kind, data), setWorkerEntry: vi.fn() }));

import { splitHwpx } from '../src/core/merge/hwpx-split.js';
import { DOM_WORKER_XML_BYTES } from '../src/core/files/zip-read.js';
import { sample } from './doc-helpers.js';

const SAMPLE = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');

/** 구역 XML 을 빈칸으로 mb 만큼 불린 HWPX (압축하면 몇십 KB). breakAt: 맨 위 둘째 문단에 강제 쪽 나눔 */
async function doc(mb: number, breakAt = false): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(readFileSync(SAMPLE));
  let x = await zip.file('Contents/section0.xml')!.async('string');
  if (breakAt) {
    // 구역 뿌리 바로 아래 둘째 문단: 첫 문단이 끝난 뒤 처음 나오는 맨 위 문단
    const root = new DOMParser().parseFromString(x, 'text/xml').documentElement!;
    const tops: string[] = [];
    for (let n = root.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) tops.push((n as unknown as { getAttribute(a: string): string | null }).getAttribute('id') ?? '');
    expect(tops.length).toBeGreaterThan(1);
    x = x.replace(/pageBreak="1"/g, 'pageBreak="0"');
    let seen = 0;
    // 맨 위 문단은 구역 뿌리의 자식이라 표 안 문단(subList 아래)보다 먼저 닫힌다: 첫 맨 위 문단이 닫힌 바로 뒤 문단에 표시
    const firstEnd = endOfFirstTop(x);
    x = x.slice(0, firstEnd) + x.slice(firstEnd).replace(/<hp:p\b([^>]*?)pageBreak="0"/, (m, a) => (seen++ ? m : `<hp:p${a}pageBreak="1"`));
  }
  zip.file('Contents/section0.xml', x + ' '.repeat(mb * 1024 * 1024));
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

/** 구역 XML 에서 첫 맨 위 문단이 끝나는 자리 (hp:p 여닫음 깊이로) */
function endOfFirstTop(x: string): number {
  const re = /<(\/?)hp:p\b[^>]*?(\/?)>/g;
  let depth = 0;
  for (let m = re.exec(x); m; m = re.exec(x)) {
    if (m[2]) { if (!depth) return re.lastIndex; continue; }
    depth += m[1] ? -1 : 1;
    if (!depth) return re.lastIndex;
  }
  return x.length;
}

beforeEach(() => runJob.mockClear());

describe('한글 나누기: 큰 문서는 작업자에서, 나눌 곳이 없으면 DOM 없이', () => {
  it('풀린 XML 이 8MB 넘는 HWPX 는 작업자에서 나눈다', async () => {
    const big = await doc(Math.ceil(DOM_WORKER_XML_BYTES / 1024 / 1024) + 1, true);
    expect(big.length).toBeLessThan(1024 * 1024);
    expect(await splitHwpx(big, 'auto')).toBe(FROM_WORKER);
    expect(runJob).toHaveBeenCalledTimes(1);
    expect(runJob.mock.calls[0][0]).toBe('hwpx-split');
    expect((runJob.mock.calls[0][1] as { mode: string }).mode).toBe('auto');
  }, 30_000);

  it('보통 크기 HWPX 는 그대로 엔진 스레드에서 나눈다 (결과도 그대로: 강제 쪽 나눔 한 곳 → 두 조각)', async () => {
    const r = await splitHwpx(await doc(0, true), 'auto');
    expect(runJob).not.toHaveBeenCalled();
    expect(r.parts.length).toBe(2);
    expect(r.pageBreaks).toBe(1);
  }, 30_000);

  it('구역 하나에 강제 쪽 나눔이 없으면 구역 XML 을 DOM 으로 세우지 않고 알린다', async () => {
    const plain = await doc(0);
    const spy = vi.spyOn(DOMParser.prototype, 'parseFromString');
    try {
      await expect(splitHwpx(plain, 'auto')).rejects.toThrow('나눌 곳이 없습니다. 구역이 하나이고 강제 쪽 나눔(Ctrl+Enter)도 없는 문서입니다.');
      await expect(splitHwpx(plain, 'section')).rejects.toThrow('나눌 곳이 없습니다. 구역이 하나뿐인 문서입니다. 강제 쪽 나눔마다 나누기를 고르세요.');
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  }, 30_000);
});

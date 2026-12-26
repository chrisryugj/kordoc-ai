/** 글자를 읽는 중에 멈추면 작업자를 바로 끝내지 않는다 (101차 k02)
 *
 *  큰 스캔 PDF 는 작업자에서 읽고, 멈추면 그 작업자를 바로 끝냈다. 모델 계산(onnxruntime)이 도는 순간에 끝내면 엔진 프로세스가 통째로 죽어
 *  다른 작업까지 끊겼다. 기다리던 쪽에는 바로 멈춤을 알리고, 작업자에는 'stop' 을 보내 읽던 쪽을 마친 뒤 끝낸다.
 *  가짜 작업자로 무엇을 보냈고 언제 끝냈는지 본다 */

import { afterEach, describe, it, expect, vi } from 'vitest';
import type { EventEmitter } from 'node:events';
import { PDFDocument } from 'pdf-lib';

type Fake = EventEmitter & { posted: unknown[]; ended: boolean };
const made = vi.hoisted(() => [] as unknown[]) as Fake[];
vi.mock('node:worker_threads', async (orig) => {
  const real = await orig<typeof import('node:worker_threads')>();
  const { EventEmitter } = await import('node:events');
  class FakeWorker extends EventEmitter {
    stdout = { pipe() {} };
    stderr = { pipe() {} };
    posted: unknown[] = [];
    ended = false;
    constructor() { super(); made.push(this as never); }
    terminate() { this.ended = true; return Promise.resolve(0); }
    postMessage(m: unknown) { this.posted.push(m); }
  }
  return { ...real, Worker: FakeWorker };
});
vi.mock('../src/core/ocr/models.js', async (orig) => ({ ...(await orig<typeof import('../src/core/ocr/models.js')>()), gatedOcr: async (o: object) => o }));

const { runJob, setWorkerEntry } = await import('../src/infra/worker.js');
const { parseInWorker } = await import('../src/core/converter/index.js');

const PDF = new TextEncoder().encode('%PDF-1.7 스캔');
const HWPX = new Uint8Array([0x50, 0x4b, 3, 4]);
const rejected = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);
/** 작업자를 띄운 뒤 멈추기를 누른다 */
async function stopped(buf: Uint8Array, ocr: boolean | 'force') {
  const ac = new AbortController(), pages: number[] = [];
  const p = rejected(parseInWorker(buf, { ocr }, (current) => pages.push(current), ac.signal));
  await vi.waitFor(() => expect(made.length).toBe(1));
  made[0].emit('message', { type: 'msg', value: { current: 1, total: 9 } });
  ac.abort();
  return { error: await p, worker: made[0], pages };
}
afterEach(() => { made.length = 0; vi.useRealTimers(); });

// 이 시험은 작업자 없이(같은 스레드에서) 돈다: 아래에서 시작 파일을 알려 주기 전에 한다
describe('작업자의 읽기 일', () => {
  it('stop 을 받으면 쪽 사이에서 그만 읽는다', async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 40; i++) doc.addPage([200, 200]);
    const buf = await doc.save(), pages: number[] = [];
    const job = runJob('parse', { buf, opts: { ocr: false } }, { onMessage: (m: { current: number }) => { pages.push(m.current); if (m.current === 3) job.next('stop'); } });
    expect((await rejected(job.result))?.name).toBe('AbortError');
    expect(pages.at(-1)).toBeLessThan(40);
  });
});

describe('글자를 읽는 작업자를 멈출 때', () => {
  it('멈춤은 바로 알리고, 작업자는 읽던 쪽을 마쳤다고 할 때 끝낸다', async () => {
    setWorkerEntry(new URL('file:///k02-entry.mjs'));
    const { error, worker, pages } = await stopped(PDF, 'force');
    expect(error?.name).toBe('AbortError');
    expect(worker.posted).toEqual(['stop']);
    expect(worker.ended).toBe(false);
    // 멈춘 뒤에 온 쪽 진행은 화면에 내지 않는다
    worker.emit('message', { type: 'msg', value: { current: 2, total: 9 } });
    expect(pages).toEqual([1]);
    worker.emit('message', { type: 'fail', message: '파싱을 취소했습니다' });
    expect(worker.ended).toBe(true);
  });

  it('30초 안에 마치지 못하면 그때 끝낸다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { worker } = await stopped(PDF, true);
    vi.advanceTimersByTime(29_000);
    expect(worker.ended).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(worker.ended).toBe(true);
  });

  it('글자를 읽지 않는 문서와 한글 문서는 전처럼 바로 끝낸다', async () => {
    for (const [buf, ocr] of [[PDF, false], [HWPX, true]] as const) {
      made.length = 0;
      const { error, worker } = await stopped(buf, ocr);
      expect(error?.name).toBe('AbortError');
      expect(worker.ended).toBe(true);
      expect(worker.posted).toEqual([]);
    }
  });
});

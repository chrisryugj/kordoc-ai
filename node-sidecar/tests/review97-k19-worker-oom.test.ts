/** 작업자 힙이 바닥나 끝나면 할 일을 적은 한국어로 알린다 (97차 k19)
 *
 *  2만 행 표 HWPX(XML 66MB)를 작업자에서 나누다 힙이 바닥나면 Node 는 exit 보다 error 를 먼저 낸다. 그 오류를 그대로 넘겨
 *  화면에 "Worker terminated due to reaching memory limit: JS heap out of memory" 가 나갔다(exit 쪽에 둔 한국어 안내는 닿지 않았다) */

import { describe, it, expect, vi } from 'vitest';
import type { EventEmitter } from 'node:events';

const made = vi.hoisted(() => [] as EventEmitter[]);
vi.mock('node:worker_threads', async (orig) => {
  const real = await orig<typeof import('node:worker_threads')>();
  const { EventEmitter } = await import('node:events');
  class FakeWorker extends EventEmitter {
    stdout = { pipe() {} };
    stderr = { pipe() {} };
    constructor() { super(); made.push(this); }
    terminate() { return Promise.resolve(0); }
    postMessage() {}
  }
  return { ...real, Worker: FakeWorker };
});

import { registerJob, runJob, setWorkerEntry } from '../src/infra/worker.js';

setWorkerEntry(new URL('file:///k19-entry.mjs'));
registerJob('k19-job', async () => 1);

describe('작업자가 끝난 까닭 알림', () => {
  it('힙이 바닥나 끝난 작업자는 영어 오류 대신 할 일을 적은 문장으로', async () => {
    const h = runJob('k19-job', {});
    made.at(-1)!.emit('error', Object.assign(new Error('Worker terminated due to reaching memory limit: JS heap out of memory'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }));
    await expect(h.result).rejects.toThrow('문서 처리 작업이 도중에 멈췄습니다. 메모리가 부족했을 수 있습니다. 다른 프로그램을 닫거나 문서를 나눠 다시 시도하세요.');
  });

  it('그 밖의 작업자 오류는 그대로 넘긴다', async () => {
    const h = runJob('k19-job', {});
    made.at(-1)!.emit('error', new Error('다른 오류'));
    await expect(h.result).rejects.toThrow('다른 오류');
  });

  it('작업자가 보낸 실패·성공은 그대로', async () => {
    const a = runJob<number>('k19-job', {});
    made.at(-1)!.emit('message', { type: 'done', value: 7 });
    expect(await a.result).toBe(7);
    const b = runJob('k19-job', {});
    made.at(-1)!.emit('message', { type: 'fail', message: '나눌 곳이 없습니다.' });
    await expect(b.result).rejects.toThrow('나눌 곳이 없습니다.');
  });
});

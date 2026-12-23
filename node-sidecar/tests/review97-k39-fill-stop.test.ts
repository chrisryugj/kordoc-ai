/** 작업자에서 도는 kordoc 채우기: 멈추면 작업자를 끝내고, 작업자가 죽으면 할 일을 적은 한국어로 알린다 (97차 k39)
 *
 *  7회차는 멈춤 신호를 작업자 채우기에 넘기지 않았다: 2만 행 표 서식의 양식 채우기를 멈춰도 작업자는 끝까지 돌고(호출 하나에 40초·2GB),
 *  값을 고쳐 다시 부른 미리보기가 작업자를 하나 더 띄웠다. 가짜 작업자로 본다: 무엇을 보냈고 언제 끝냈는지 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sample, setupEnv } from './doc-helpers.js';

type Fake = EventEmitter & { posted: Array<{ id: number; values: Record<string, string> }>; ended: boolean };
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
    postMessage(m: unknown) { if (m !== 'close') this.posted.push(m); }
  }
  return { ...real, Worker: FakeWorker };
});

const { setWorkerEntry } = await import('../src/infra/worker.js');
const { FILL_TUNING, fillRaw } = await import('../src/core/fill/worker.js');
const { formFill } = await import('../src/core/fill/index.js');
const kordoc = await import('kordoc');

setWorkerEntry(new URL('file:///k39-entry.mjs'));
const env = setupEnv();
const FORM = sample('3-민원서류_정보공개 청구서.hwpx');
const bytes = readFileSync(FORM);
const buf = () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const tick = () => new Promise((r) => setTimeout(r, 0));
/** n번째 가짜 작업자가 요청을 count 개 받을 때까지 (칸 수를 세는 동안은 아직 보내지 않는다) */
const sent = async (n = 0, count = 1) => { for (let i = 0; i < 300 && (made[n]?.posted.length ?? 0) < count; i++) await new Promise((r) => setTimeout(r, 10)); };
/** 가짜 작업자가 받은 요청에 진짜 kordoc 으로 답한다 */
const answer = async (w: Fake, at = w.posted.length - 1) => {
  const req = w.posted[at] as unknown as { id: number; buf: ArrayBuffer; values: Record<string, string>; blocked?: string[] };
  w.emit('message', { type: 'msg', value: { id: req.id, ok: true, value: await kordoc.fillHwpx(req.buf, req.values, req.blocked ? new Set(req.blocked) : undefined) } });
};
const rejected = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);

beforeEach(async () => {
  // 앞 시험의 작업자는 쉬어서 끝난다
  Object.assign(FILL_TUNING, { cells: 0, minXml: 0, holdMs: 5 });
  await new Promise((r) => setTimeout(r, 150));
  made.length = 0;
});

describe('작업자 채우기: 멈춤', () => {
  it('채우는 중에 멈추면 바로 멈춤으로 끝나고 그 작업자를 끝낸다. 다음 채우기는 새 작업자가 한다', async () => {
    const ac = new AbortController();
    const p = rejected(fillRaw(buf(), { 주소: '가온시 시청로 1' }, undefined, ac.signal));
    await sent();
    expect(made.length).toBe(1);
    expect(made[0].posted.length).toBe(1);
    expect(made[0].ended).toBe(false);
    ac.abort();
    expect((await p)?.name).toBe('AbortError');
    expect(made[0].ended).toBe(true);
    const next = fillRaw(buf(), { 주소: '가온시 시청로 2' });
    await sent(1);
    expect(made.length).toBe(2);
    await answer(made[1]);
    expect((await next).filled.map((f) => f.value)).toEqual(['가온시 시청로 2']);
  });

  it('줄에 서 있던 채우기를 멈추면 그것만 빠지고, 채우던 것은 그대로 끝난다', async () => {
    const ac = new AbortController();
    const first = fillRaw(buf(), { 주소: '첫째' });
    const second = rejected(fillRaw(buf(), { 주소: '둘째' }, undefined, ac.signal));
    const third = fillRaw(buf(), { 주소: '셋째' });
    await sent();
    await tick();
    expect(made.length).toBe(1);
    expect(made[0].posted.map((r) => r.values.주소)).toEqual(['첫째']);
    ac.abort();
    expect((await second)?.name).toBe('AbortError');
    expect(made[0].ended).toBe(false);
    await answer(made[0]);
    expect((await first).filled[0].value).toBe('첫째');
    await sent(0, 2);
    expect(made[0].posted.map((r) => r.values.주소)).toEqual(['첫째', '셋째']);
    await answer(made[0]);
    expect((await third).filled[0].value).toBe('셋째');
  });

  it('양식 채우기 저장을 채우는 중에 멈추면 결과 파일도 빈 파일도 남지 않는다', async () => {
    const out = join(env.out, 'k39-stop');
    const ac = new AbortController();
    const p = rejected(formFill({ input_path: FORM, values: { 주소: '가온시 시청로 1' }, output_path: join(out, '채움.hwpx') }, ac.signal));
    await sent();
    expect(made[0].posted.length).toBe(1);
    ac.abort();
    expect((await p)?.name).toBe('AbortError');
    expect(made[0].ended).toBe(true);
    expect(readdirSync(env.out).filter((n) => n.startsWith('k39-stop'))).toEqual([]);
  }, 30_000);
});

describe('작업자 채우기: 작업자가 죽었을 때', () => {
  it('메모리가 모자라 끝난 작업자는 영어 오류 대신 할 일을 적은 문장으로 알리고, 다음 채우기는 새 작업자가 한다', async () => {
    const p = rejected(formFill({ input_path: FORM, values: { 주소: '가온시 시청로 1' }, dry_run: true }));
    await sent();
    made[0].emit('error', Object.assign(new Error('Worker terminated due to reaching memory limit: JS heap out of memory'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }));
    expect((await p)?.message).toBe('문서 처리 작업이 도중에 멈췄습니다. 메모리가 부족했을 수 있습니다. 다른 프로그램을 닫거나 문서를 나눠 다시 시도하세요.');
    const next = fillRaw(buf(), { 주소: '다시' });
    await sent(1);
    expect(made.length).toBe(2);
    await answer(made[1]);
    expect((await next).filled[0].value).toBe('다시');
  }, 30_000);

  it('kordoc 이 던진 오류는 그 글 그대로 넘긴다', async () => {
    const p = rejected(fillRaw(buf(), { 주소: '가' }));
    await sent();
    const req = made[0].posted[0];
    made[0].emit('message', { type: 'msg', value: { id: req.id, ok: false, error: 'HWPX 묶음을 읽을 수 없습니다.' } });
    expect((await p)?.message).toBe('HWPX 묶음을 읽을 수 없습니다.');
  });
});

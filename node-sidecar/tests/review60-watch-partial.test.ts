/** 60차 리뷰 L3: 느리게 써지는 문서(공유 폴더 복사·스캐너)를 지켜보기가 쓰는 도중에 읽어 "손상" 실패로 알렸다.
 *  방금(1분 안) 바뀐 문서가 끝이 없으면(ZIP 끝 레코드·PDF %%EOF) 알리지 않고 다음 훑기에서 다시 본다.
 *  끝까지 써진 깨진 문서와 오래 그대로인 잘린 문서는 전처럼 알린다 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const notes = vi.hoisted(() => [] as Array<{ method: string; params: Record<string, unknown> }>);
vi.mock('../src/infra/progress.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/progress.js')>()),
  sendProgress: vi.fn(),
  sendNotification: vi.fn((method: string, params: Record<string, unknown>) => { notes.push({ method, params }); }),
}));

import { stopAllWatchers, watchRetry } from '../src/core/watch/index.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const PDF = sample('1-받은공문_도민체육대회 참가 협조 요청.pdf');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(100); };
const eventsOf = (p: string) => notes.filter((n) => n.method === 'watch_event' && n.params.path === p).map((n) => ({ ok: n.params.ok, error: n.params.error }));
const WRITING = watchRetry.writingMs;

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
afterEach(() => { stopAllWatchers(); watchRetry.writingMs = WRITING; });

describe('60차 L3: 쓰는 중인 문서', () => {
  it.each([
    ['HWPX', SRC, '느린 복사.hwpx'],
    ['PDF', PDF, '스캐너.pdf'],
  ])('%s: 2.5초 간격으로 세 번에 나눠 써지는 문서를 다 써진 뒤에 한 번만 바꾼다 (중간 실패 알림 없이)', async (_n, src, name) => {
    const dir = join(env.base, `slow-${_n}`); const out = join(env.base, `slow-${_n}-out`);
    mkdirSync(dir, { recursive: true });
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    const bytes = readFileSync(src);
    const target = join(dir, name);
    const third = Math.ceil(bytes.length / 3);
    writeFileSync(target, bytes.subarray(0, third));
    await sleep(2500);
    appendFileSync(target, bytes.subarray(third, third * 2));
    await sleep(2500);
    appendFileSync(target, bytes.subarray(third * 2));
    await until(() => eventsOf(target).length > 0, 20_000);
    await sleep(1000);
    expect(eventsOf(target)).toEqual([{ ok: true, error: undefined }]);
  }, 60_000);

  it('끝이 잘린 채 그대로인 문서는 쓰는 중으로 볼 시간이 지나면 한 번 알린다', async () => {
    watchRetry.writingMs = 4000;
    const dir = join(env.base, 'cut'); const out = join(env.base, 'cut-out');
    mkdirSync(dir, { recursive: true });
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    const target = join(dir, '잘림.hwpx');
    writeFileSync(target, readFileSync(SRC).subarray(0, 4000));
    // 첫 읽기(디바운스 1.5초 + 0.5초) 뒤에도 쓰는 중으로 보는 동안은 알리지 않는다
    await sleep(3500);
    expect(eventsOf(target)).toEqual([]);
    await until(() => eventsOf(target).length > 0, 20_000);
    await sleep(6000);
    const ev = eventsOf(target);
    expect(ev).toHaveLength(1);
    expect(ev[0].ok).toBe(false);
  }, 60_000);

  it('끝까지 써진(ZIP 끝 레코드가 있는) 깨진 문서는 바로 알린다', async () => {
    const dir = join(env.base, 'broken'); const out = join(env.base, 'broken-out');
    mkdirSync(dir, { recursive: true });
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    const target = join(dir, '깨짐.hwpx');
    writeFileSync(target, Buffer.concat([Buffer.from('PK\u0003\u0004 not a zip at all'), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)]));
    await until(() => eventsOf(target).length > 0, 15_000);
    expect(eventsOf(target)).toEqual([{ ok: false, error: expect.any(String) }]);
  }, 30_000);
});

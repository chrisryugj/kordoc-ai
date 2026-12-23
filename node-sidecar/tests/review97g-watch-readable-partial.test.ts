/** 97차 8회차: 덜 써진 PDF 가 읽히면 지켜보기가 그 글을 결과로 쓰고 성공으로 알렸다.
 *  60차의 "쓰는 중" 판정은 못 읽은 문서에만 걸렸는데, 3분의 2만 써진 PDF 는 앞쪽 쪽이 읽힌다(예제 공문: 687자 가운데 559자).
 *  스캐너·공유 폴더 복사가 느리면 뒤쪽이 빠진 결과가 나갔다. 시간에 기대지 않게 덜 써진 채 멈춘 파일로 본다 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const notes = vi.hoisted(() => [] as Array<{ method: string; params: Record<string, unknown> }>);
vi.mock('../src/infra/progress.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/progress.js')>()),
  sendProgress: vi.fn(),
  sendNotification: vi.fn((method: string, params: Record<string, unknown>) => { notes.push({ method, params }); }),
}));

import { stopAllWatchers, watchRetry } from '../src/core/watch/index.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const PDF = sample('1-받은공문_도민체육대회 참가 협조 요청.pdf');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(100); };
const eventsOf = (p: string) => notes.filter((n) => n.method === 'watch_event' && n.params.path === p).map((n) => ({ ok: n.params.ok, error: n.params.error }));
const WRITING = watchRetry.writingMs;

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
afterEach(() => { stopAllWatchers(); watchRetry.writingMs = WRITING; });

describe('덜 써졌지만 읽히는 PDF', () => {
  it('3분의 2만 써진 채 멈춰 있는 동안은 결과도 알림도 없고, 마저 써지면 한 번만 바꾼다', async () => {
    const dir = join(env.base, 'readable'); const out = join(env.base, 'readable-out');
    mkdirSync(dir, { recursive: true });
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    const bytes = readFileSync(PDF);
    const cut = Math.ceil(bytes.length / 3) * 2;
    const target = join(dir, '스캐너.pdf');
    writeFileSync(target, bytes.subarray(0, cut));
    // 첫 읽기(디바운스 1.5초 + 0.5초)와 다시 훑기(5초)를 지나도록 기다린다
    await sleep(8000);
    expect(eventsOf(target)).toEqual([]);
    expect(existsSync(out) ? readdirSync(out) : []).toEqual([]);
    appendFileSync(target, bytes.subarray(cut));
    await until(() => eventsOf(target).length > 0, 20_000);
    await sleep(1000);
    expect(eventsOf(target)).toEqual([{ ok: true, error: undefined }]);
    const made = notes.find((n) => n.method === 'watch_event' && n.params.path === target)?.params.output_path as string;
    expect(readFileSync(made, 'utf-8')).toContain('끝.');
  }, 60_000);

  it('끝 표시 없이 오래 그대로인 읽히는 PDF 는 쓰는 중으로 볼 시간이 지나면 바꾼다', async () => {
    watchRetry.writingMs = 4000;
    const dir = join(env.base, 'readable-old'); const out = join(env.base, 'readable-old-out');
    mkdirSync(dir, { recursive: true });
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    const bytes = readFileSync(PDF);
    const target = join(dir, '끝 없음.pdf');
    writeFileSync(target, bytes.subarray(0, Math.ceil(bytes.length / 3) * 2));
    await sleep(3500);
    expect(eventsOf(target)).toEqual([]);
    await until(() => eventsOf(target).length > 0, 30_000);
    expect(eventsOf(target)).toEqual([{ ok: true, error: undefined }]);
  }, 60_000);
});

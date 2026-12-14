/** 65차: 지켜보기가 결과를 쓰지 못하면(결과 폴더가 읽기 전용, 결과 글을 다른 프로그램이 쥠) 원본이 잠긴 것으로 보아 5초마다
 *  문서를 처음부터 다시 읽었다(1쪽 HWPX 60초에 12번, 5쪽 스캔 PDF 는 CPU 168초). 쓸 수 있는지 먼저 보고, 읽은 글은 들고 있는다 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({ reads: [] as string[], notes: [] as Array<{ path: string; ok: boolean; error?: string }>, writeFails: 0, writes: 0 }));
vi.mock('../src/infra/progress.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/progress.js')>()),
  sendProgress: vi.fn(),
  sendNotification: vi.fn((m: string, p: never) => { if (m === 'watch_event') h.notes.push(p); }),
}));
vi.mock('../src/core/converter/index.js', async (orig) => {
  const real = await orig<typeof import('../src/core/converter/index.js')>();
  return { ...real, convert: (p: { path: string }, s?: AbortSignal) => { h.reads.push(p.path); return real.convert(p as never, s); } };
});
vi.mock('../src/core/files/io.js', async (orig) => {
  const real = await orig<typeof import('../src/core/files/io.js')>();
  return {
    ...real,
    atomicWriteFile: (path: string, data: never) => {
      h.writes++;
      if (h.writeFails-- > 0) return Promise.reject(Object.assign(new Error(`EPERM: operation not permitted, rename '${path}'`), { code: 'EPERM', syscall: 'rename', path }));
      return real.atomicWriteFile(path, data);
    },
  };
});

import { stopAllWatchers } from '../src/core/watch/index.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(100); };
let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
afterEach(() => { stopAllWatchers(); h.reads.length = 0; h.notes.length = 0; h.writeFails = 0; h.writes = 0; });
const start = async (name: string) => {
  const dir = join(env.base, name); const out = join(env.base, `${name}-out`);
  mkdirSync(dir, { recursive: true });
  await call('watch_start', { dir, out_dir: out, format: 'md' });
  return { out, doc: join(dir, '공문.hwpx') };
};

describe('65차: 결과를 쓸 수 없는 지켜보기', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('결과 폴더에 쓸 수 없으면 문서를 읽지 않고 한 번만 알리며, 쓸 수 있게 되면 한 번 바꾼다', async () => {
    const { out, doc } = await start('readonly');
    chmodSync(out, 0o555);
    copyFileSync(SRC, doc);
    try {
      await until(() => h.notes.length > 0, 10_000);
      await sleep(9000); // 다시 훑기 한두 번
      expect(h.reads).toEqual([]);
      expect(h.notes).toHaveLength(1);
      expect(h.notes[0]).toMatchObject({ path: doc, ok: false });
      expect(h.notes[0].error).toContain('readonly-out');
    } finally {
      chmodSync(out, 0o755);
    }
    await until(() => h.notes.length > 1, 15_000);
    expect(h.notes[1]).toMatchObject({ path: doc, ok: true });
    expect(h.reads).toHaveLength(1);
    expect(readdirSync(out)).toEqual(['공문_hwpx.md']);
  }, 60_000);

  it('결과 글을 다른 프로그램이 쥐고 있으면 읽은 글을 들고 쓰기만 다시 한다', async () => {
    h.writeFails = 2;
    const { out, doc } = await start('held');
    copyFileSync(SRC, doc);
    await until(() => h.notes.some((n) => n.ok), 35_000);
    expect(h.notes.map((n) => n.ok)).toEqual([false, true]);
    expect(h.writes).toBe(3);
    expect(h.reads).toHaveLength(1);
    expect(readFileSync(join(out, '공문_hwpx.md'), 'utf-8')).toContain('체육대회');
  }, 60_000);

  it('쓰기를 기다리는 사이 원본을 다시 저장하면 새 판을 읽어 쓴다', async () => {
    h.writeFails = 1;
    const { out, doc } = await start('resaved');
    copyFileSync(SRC, doc);
    await until(() => h.notes.length > 0, 15_000);
    copyFileSync(sample('2-결재전점검_연습.hwpx'), doc);
    await until(() => h.notes.some((n) => n.ok), 25_000);
    expect(h.reads).toHaveLength(2);
    expect(existsSync(join(out, '공문_hwpx.md'))).toBe(true);
    expect(readFileSync(join(out, '공문_hwpx.md'), 'utf-8')).not.toContain('도민체육대회');
  }, 60_000);

  it('쓰기를 기다리다 원본이 지워지면 들고 있던 글과 알린 기록을 버린다: 같은 이름으로 다시 온 문서가 막히면 또 알린다', async () => {
    h.writeFails = 99;
    const { doc } = await start('removed');
    copyFileSync(SRC, doc);
    await until(() => h.notes.length > 0, 15_000);
    rmSync(doc); // 다시 해 보기를 기다리는 사이 (다음 훑기 전)
    await sleep(7000);
    copyFileSync(SRC, doc);
    await until(() => h.notes.length > 1, 15_000);
    expect(h.notes.map((n) => n.ok)).toEqual([false, false]);
    expect(h.reads).toHaveLength(2);
  }, 60_000);
});

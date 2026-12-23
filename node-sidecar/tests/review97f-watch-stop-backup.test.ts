/** 97차 6회: 지켜보기가 사용자의 파일을 백업하고 결과를 쓰는 사이 그만 보기를 누르면, 백업(.bak)은 남고 그 자리는 새 결과로 덮였는데
 *  알림이 없었다(멈춘 지켜보기의 늦은 성공 알림을 막는 처리가 백업 알림까지 막았다) */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({
  notes: [] as Array<{ id: string; path: string; ok: boolean; error?: string; output_path?: string; backup_path?: string }>,
  beforeWrite: null as null | (() => void),
}));
vi.mock('../src/infra/progress.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/progress.js')>()),
  sendProgress: vi.fn(),
  sendNotification: vi.fn((m: string, p: never) => { if (m === 'watch_event') h.notes.push(p); }),
}));
vi.mock('../src/core/files/io.js', async (orig) => {
  const real = await orig<typeof import('../src/core/files/io.js')>();
  return { ...real, atomicWriteFile: vi.fn(async (...a: Parameters<typeof real.atomicWriteFile>) => { h.beforeWrite?.(); return real.atomicWriteFile(...a); }) };
});

import { stopAllWatchers, watchStop } from '../src/core/watch/index.js';

import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(100); };
let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
afterEach(() => { h.beforeWrite = null; stopAllWatchers(); h.notes.length = 0; });

describe('백업 알림', () => {
  it('백업하고 쓰는 사이 그만 보기를 눌러도 남긴 백업은 알린다', async () => {
    const dir = join(env.base, 'stop'); const out = join(env.base, 'stop-out');
    mkdirSync(dir, { recursive: true }); mkdirSync(out, { recursive: true });
    writeFileSync(join(out, '공문_hwpx.md'), '내가 손으로 정리해 둔 글');
    const { id } = await call<{ id: string }>('watch_start', { dir, out_dir: out, format: 'md' });
    // 결과를 바꿔 넣기 바로 앞에서 그만 보기
    h.beforeWrite = () => { h.beforeWrite = null; watchStop(id); };
    copyFileSync(SRC, join(dir, '공문.hwpx'));
    // 알림으로 기다린다: 백업 뒤 결과를 바꿔 넣기까지가 0.5초를 넘는 기계(백신이 새 파일을 쥐는 Windows)에서 덮기 전 글을 읽고 실패했다
    await until(() => h.notes.length > 0, 15_000);
    expect(readFileSync(join(out, '공문_hwpx.md.bak'), 'utf-8')).toBe('내가 손으로 정리해 둔 글');
    expect(readFileSync(join(out, '공문_hwpx.md'), 'utf-8')).toContain('체육대회');
    expect(h.notes).toEqual([expect.objectContaining({ ok: true, output_path: join(out, '공문_hwpx.md'), backup_path: join(out, '공문_hwpx.md.bak') })]);
  }, 30_000);

  it('백업 없이 쓴 결과는 그만 본 뒤에 알리지 않는다 (그대로)', async () => {
    const dir = join(env.base, 'stop2'); const out = join(env.base, 'stop2-out');
    mkdirSync(dir, { recursive: true });
    const { id } = await call<{ id: string }>('watch_start', { dir, out_dir: out, format: 'md' });
    h.beforeWrite = () => { h.beforeWrite = null; watchStop(id); };
    copyFileSync(SRC, join(dir, '공문.hwpx'));
    await until(() => existsSync(join(out, '공문_hwpx.md')), 15_000);
    await sleep(500);
    expect(h.notes).toEqual([]);
  }, 30_000);
});

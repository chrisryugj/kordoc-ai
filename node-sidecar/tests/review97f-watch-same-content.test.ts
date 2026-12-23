/** 97차 6회: 지켜보기는 기록(watch-written.json)이 없는 결과를 내용이 새 결과와 똑같아도 백업했다. 기록을 남기지 않던 판에서 올린 PC·
 *  기록이 깨진 PC·저장 전에 엔진이 죽은 몫의 결과가 그렇다: 원본 폴더를 통째로 다시 복사하면(동기화 도구·다시 내려받기)
 *  손대지 않은 결과마다 똑같은 `.bak` 이 하나씩 생기고 문서마다 "덮어쓰기 전 파일을 남겼습니다" 가 떴다 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({
  notes: [] as Array<{ id: string; path: string; ok: boolean; error?: string; output_path?: string; backup_path?: string }>,
}));
vi.mock('../src/infra/progress.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/progress.js')>()),
  sendProgress: vi.fn(),
  sendNotification: vi.fn((m: string, p: never) => { if (m === 'watch_event') h.notes.push(p); }),
}));

import { stopAllWatchers } from '../src/core/watch/index.js';
import { WRITTEN_FILE, writeResult } from '../src/core/watch/written.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(100); };
let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
afterEach(() => { stopAllWatchers(); h.notes.length = 0; });
const write = (p: string, d: string) => { writeFileSync(p, d); return Promise.resolve(); };

describe('기록 없는 결과', () => {
  it('내용이 새 결과와 같으면 백업하지 않고, 다음부터는 앱이 쓴 판으로 안다', async () => {
    const f = join(env.work, 'same.md');
    writeFileSync(f, '지켜보기가 예전 판에서 써 둔 글');
    expect(await writeResult(f, '지켜보기가 예전 판에서 써 둔 글', write)).toBeUndefined();
    expect(existsSync(`${f}.bak`)).toBe(false);
    expect(await writeResult(f, '원본이 바뀐 뒤의 글', write)).toBeUndefined();
    expect(readdirSync(env.work).filter((n) => n.endsWith('.bak'))).toEqual([]);
  });

  it('내용이 다르면 그대로 백업한다', async () => {
    const f = join(env.work, 'differ.md');
    writeFileSync(f, '사용자가 정리해 둔 글');
    expect(await writeResult(f, '지켜보기가 쓸 글', write)).toBe(`${f}.bak`);
    expect(readFileSync(`${f}.bak`, 'utf-8')).toBe('사용자가 정리해 둔 글');
  });

  it('기록을 남기지 않던 판의 결과 폴더: 원본을 다시 복사해도 손대지 않은 결과에는 백업이 생기지 않는다', async () => {
    const dir = join(env.base, 'old'); const out = join(env.base, 'old-out');
    mkdirSync(dir, { recursive: true });
    const { id } = await call<{ id: string }>('watch_start', { dir, out_dir: out, format: 'md' });
    copyFileSync(SRC, join(dir, '공문.hwpx'));
    await until(() => h.notes.some((n) => n.ok), 15_000);
    await call('watch_stop', { id });
    // 기록이 없던 때로
    writeFileSync(join(env.data, WRITTEN_FILE), JSON.stringify({ v: 1, files: {} }));
    h.notes.length = 0;
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    await sleep(1100);
    copyFileSync(SRC, join(dir, '공문.hwpx'));
    await until(() => h.notes.some((n) => n.ok), 15_000);
    expect(h.notes.find((n) => n.ok)?.backup_path).toBeUndefined();
    expect(readdirSync(out)).toEqual(['공문_hwpx.md']);
  }, 50_000);
});

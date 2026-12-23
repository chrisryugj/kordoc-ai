/** 97차 6회: 다시 해 볼 문서의 실패는 처음 한 번만 알렸다. 읽기 전용 결과(또는 잠긴 원본)로 알린 문서가 그 뒤 다른 까닭
 *  (백업을 만들 수 없음)으로 막히면 다시 알리지 않아, 화면에는 이미 푼 옛 까닭만 남고 문서는 계속 안 바뀌었다 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({
  notes: [] as Array<{ id: string; path: string; ok: boolean; error?: string; output_path?: string; backup_path?: string }>,
}));
vi.mock('../src/infra/progress.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/progress.js')>()),
  sendProgress: vi.fn(),
  sendNotification: vi.fn((m: string, p: never) => { if (m === 'watch_event') h.notes.push(p); }),
}));

import { reload } from '../src/infra/config.js';
import { stopAllWatchers } from '../src/core/watch/index.js';
import { BACKUP_BLOCKED, flushWritten } from '../src/core/watch/written.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(100); };
let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
afterEach(() => { stopAllWatchers(); h.notes.length = 0; });

describe('다시 해 볼 문서의 알림', () => {
  it('읽기 전용 결과로 알린 문서가 그 뒤 백업을 못 해 막히면 그 까닭을 다시 알린다', async () => {
    const dir = join(env.base, 'two'); const out = join(env.base, 'two-out');
    mkdirSync(dir, { recursive: true }); mkdirSync(out, { recursive: true });
    const res = join(out, '공문_hwpx.md');
    writeFileSync(res, '남겨야 할 글');
    chmodSync(res, 0o444);
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    copyFileSync(SRC, join(dir, '공문.hwpx'));
    await until(() => h.notes.length > 0, 15_000);
    expect(h.notes[0]).toMatchObject({ ok: false });
    expect(h.notes[0].error).toContain('읽기 전용');
    expect(existsSync(`${res}.bak`)).toBe(false);
    // 읽기 전용은 풀었는데 이제 백업을 만들 수 없다
    const blocker = join(env.base, 'not-a-dir'); writeFileSync(blocker, 'x');
    writeFileSync(join(env.data, 'settings.json'), JSON.stringify({ convert: { output_dir: env.out, ocr: 'off', backup_dir: join(blocker, 'bak') } }));
    reload();
    chmodSync(res, 0o644);
    try {
      await until(() => h.notes.length > 1, 20_000);
      expect(h.notes[1]).toMatchObject({ ok: false, error: BACKUP_BLOCKED('공문_hwpx.md') });
      // 같은 까닭은 훑을 때마다 다시 알리지 않는다
      await sleep(8000);
      expect(h.notes).toHaveLength(2);
    } finally {
      writeFileSync(join(env.data, 'settings.json'), JSON.stringify({ convert: { output_dir: env.out, ocr: 'off' } }));
      reload();
    }
    await until(() => h.notes.some((n) => n.ok), 20_000);
    expect(h.notes.find((n) => n.ok)?.backup_path).toBe(`${res}.bak`);
    flushWritten();
  }, 80_000);
});

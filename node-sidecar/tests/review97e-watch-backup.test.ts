/** 97차 5회: 폴더 지켜보기가 결과 폴더의 같은 이름 파일을 그냥 덮었다. 결과 폴더에 미리 있던 사용자의 `공문_hwpx.md`,
 *  결과에 검토 의견을 덧붙인 판이 원본이 바뀔 때 백업·알림 없이 사라졌다. 앱이 마지막으로 쓴 판이 아니면 백업한 뒤 덮는다 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({ notes: [] as Array<{ path: string; ok: boolean; error?: string; output_path?: string; backup_path?: string }> }));
vi.mock('../src/infra/progress.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/progress.js')>()),
  sendProgress: vi.fn(),
  sendNotification: vi.fn((m: string, p: never) => { if (m === 'watch_event') h.notes.push(p); }),
}));

import { reload } from '../src/infra/config.js';
import { pathKey } from '../src/core/files/backup.js';
import { stopAllWatchers } from '../src/core/watch/index.js';
import { BACKUP_BLOCKED, MAX_MARKS, WRITTEN_FILE, flushWritten, writeResult } from '../src/core/watch/written.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const SRC2 = sample('2-결재전점검_연습.hwpx');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(100); };
let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
afterEach(() => { stopAllWatchers(); h.notes.length = 0; });
const oks = () => h.notes.filter((n) => n.ok);
const write = (p: string, d: string) => { writeFileSync(p, d); return Promise.resolve(); };
const ledger = () => JSON.parse(readFileSync(join(env.data, WRITTEN_FILE), 'utf-8')) as { files: Record<string, { size: number; sha256: string }> };

describe('지켜보기 결과 덮어쓰기 전 백업', () => {
  it('결과 폴더에 미리 있던 같은 이름 파일은 첫 바꾸기에서 .bak 으로 남기고 알린다', async () => {
    const dir = join(env.base, 'pre'); const out = join(env.base, 'pre-out');
    mkdirSync(dir, { recursive: true }); mkdirSync(out, { recursive: true });
    writeFileSync(join(out, '공문_hwpx.md'), '내가 손으로 정리해 둔 글');
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    copyFileSync(SRC, join(dir, '공문.hwpx'));
    await until(() => oks().length > 0, 15_000);
    expect(readFileSync(join(out, '공문_hwpx.md'), 'utf-8')).toContain('체육대회');
    expect(readFileSync(join(out, '공문_hwpx.md.bak'), 'utf-8')).toBe('내가 손으로 정리해 둔 글');
    expect(oks()[0]).toMatchObject({ output_path: join(out, '공문_hwpx.md'), backup_path: join(out, '공문_hwpx.md.bak') });
  }, 30_000);

  it('앱이 쓴 결과는 그냥 덮고, 사용자가 검토 의견을 덧붙인 결과는 백업한 뒤 덮는다. 그만 보고 다시 걸어도 손대지 않은 결과에는 백업이 생기지 않는다', async () => {
    const dir = join(env.base, 'note'); const out = join(env.base, 'note-out');
    mkdirSync(dir, { recursive: true });
    const doc = join(dir, '공문.hwpx'); const res = join(out, '공문_hwpx.md');
    const { id } = await call<{ id: string }>('watch_start', { dir, out_dir: out, format: 'md' });
    copyFileSync(SRC, doc);
    await until(() => oks().length === 1, 15_000);
    copyFileSync(SRC2, doc);
    await until(() => oks().length === 2, 15_000);
    expect(readdirSync(out)).toEqual(['공문_hwpx.md']);
    expect(oks()[1].backup_path).toBeUndefined();

    appendFileSync(res, '\n검토 의견: 3항 일정 확인 필요');
    const noted = readFileSync(res, 'utf-8');
    copyFileSync(SRC, doc);
    await until(() => oks().length === 3, 15_000);
    expect(readFileSync(join(out, '공문_hwpx.md.bak'), 'utf-8')).toBe(noted);
    expect(oks()[2].backup_path).toBe(join(out, '공문_hwpx.md.bak'));
    expect(readFileSync(res, 'utf-8')).not.toContain('검토 의견');

    await call('watch_stop', { id });
    expect(Object.keys(ledger().files)).toContain(pathKey(res));
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    copyFileSync(SRC2, doc);
    await until(() => oks().length === 4, 15_000);
    expect(oks()[3].backup_path).toBeUndefined();
    expect(readdirSync(out).sort()).toEqual(['공문_hwpx.md', '공문_hwpx.md.bak']);
  }, 80_000);

  it('백업을 못 하면 그 문서는 실패로 알리고 덮지 않는다', async () => {
    const dir = join(env.base, 'nobak'); const out = join(env.base, 'nobak-out');
    mkdirSync(dir, { recursive: true }); mkdirSync(out, { recursive: true });
    writeFileSync(join(out, '공문_hwpx.md'), '남겨야 할 글');
    // 백업 폴더 자리에 파일이 있어 백업을 만들 수 없다
    const blocker = join(env.base, 'not-a-dir'); writeFileSync(blocker, 'x');
    writeFileSync(join(env.data, 'settings.json'), JSON.stringify({ convert: { output_dir: env.out, ocr: 'off', backup_dir: join(blocker, 'bak') } }));
    reload();
    try {
      await call('watch_start', { dir, out_dir: out, format: 'md' });
      copyFileSync(SRC, join(dir, '공문.hwpx'));
      await until(() => h.notes.length > 0, 15_000);
      expect(h.notes[0]).toMatchObject({ ok: false, error: BACKUP_BLOCKED('공문_hwpx.md') });
      expect(readFileSync(join(out, '공문_hwpx.md'), 'utf-8')).toBe('남겨야 할 글');
    } finally {
      writeFileSync(join(env.data, 'settings.json'), JSON.stringify({ convert: { output_dir: env.out, ocr: 'off' } }));
      reload();
    }
    // 백업할 수 있게 되면 다음 훑기에서 백업하고 쓴다
    await until(() => oks().length > 0, 20_000);
    expect(oks()[0].backup_path).toBe(join(out, '공문_hwpx.md.bak'));
    expect(readFileSync(join(out, '공문_hwpx.md.bak'), 'utf-8')).toBe('남겨야 할 글');
    expect(readFileSync(join(out, '공문_hwpx.md'), 'utf-8')).toContain('체육대회');
  }, 50_000);
});

describe('지켜보기 결과 기록(watch-written.json)', () => {
  it('문서마다 쓰지 않고 묶어 쓰며, 다른 엔진이 그사이 적은 기록을 지우지 않는다', async () => {
    const a = join(env.work, 'a.md'); const b = join(env.work, 'b.md');
    flushWritten();
    const before = existsSync(join(env.data, WRITTEN_FILE)) ? readFileSync(join(env.data, WRITTEN_FILE), 'utf-8') : '';
    await writeResult(a, '가', write);
    await writeResult(b, '나', write);
    // 아직 파일에 쓰지 않았다
    expect(existsSync(join(env.data, WRITTEN_FILE)) ? readFileSync(join(env.data, WRITTEN_FILE), 'utf-8') : '').toBe(before);
    // 다른 엔진이 그사이 제 기록을 적었다
    const other = before ? JSON.parse(before) as { v: number; files: Record<string, unknown> } : { v: 1, files: {} };
    other.files['/다른 엔진/결과.md'] = { size: 3, mtimeMs: 1, sha256: 'x' };
    writeFileSync(join(env.data, WRITTEN_FILE), JSON.stringify(other));
    flushWritten();
    const keys = Object.keys(ledger().files);
    expect(keys).toEqual(expect.arrayContaining([pathKey(a), pathKey(b), '/다른 엔진/결과.md']));
    // 기록과 같은 판은 백업 없이, 바깥에서 고친 판은 백업
    expect(await writeResult(a, '가2', write)).toBeUndefined();
    writeFileSync(a, '바깥에서 고침');
    expect(await writeResult(a, '가3', write)).toBe(`${a}.bak`);
    expect(readFileSync(`${a}.bak`, 'utf-8')).toBe('바깥에서 고침');
  });

  it('엔진이 다시 켜져도(메모리 기록 없음) 파일의 기록으로 앱이 쓴 판을 알아본다', async () => {
    const f = join(env.work, 'restart.md');
    await writeResult(f, '앱이 쓴 글', write);
    flushWritten();
    vi.resetModules();
    const fresh = await import('../src/core/watch/written.js');
    expect(await fresh.writeResult(f, '앱이 쓴 글 2', write)).toBeUndefined();
    fresh.flushWritten();
    writeFileSync(f, '바깥에서 고친 글');
    vi.resetModules();
    expect(await (await import('../src/core/watch/written.js')).writeResult(f, '앱이 쓴 글 3', write)).toBe(`${f}.bak`);
  });

  // Windows 는 255자를 넘는 이름을 없는 파일(ENOENT)로 답해 이 방법으로는 '볼 수 없음'을 만들 수 없다
  it.skipIf(process.platform === 'win32')('결과 자리를 잠깐 볼 수 없으면(없는 것이 아님) 쓰지 않는다', async () => {
    const f = join(env.work, 'x'.repeat(300) + '.md');
    let wrote = false;
    await expect(writeResult(f, '글', () => { wrote = true; return Promise.resolve(); })).rejects.toMatchObject({ code: 'ENAMETOOLONG' });
    expect(wrote).toBe(false);
  });

  it('쓰기가 실패하면 이번에 만든 백업을 지운다', async () => {
    const f = join(env.work, 'locked.md');
    writeFileSync(f, '사용자 글');
    await expect(writeResult(f, '새 글', () => Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' })))).rejects.toMatchObject({ code: 'EBUSY' });
    expect(existsSync(`${f}.bak`)).toBe(false);
    expect(readFileSync(f, 'utf-8')).toBe('사용자 글');
  });

  it('상한을 넘으면 오래된 것부터 버린다', async () => {
    flushWritten();
    const files = Object.fromEntries(Array.from({ length: MAX_MARKS }, (_, i) => [`/옛/결과-${i}.md`, { size: 1, mtimeMs: 1, sha256: 'x' }]));
    writeFileSync(join(env.data, WRITTEN_FILE), JSON.stringify({ v: 1, files }));
    const f = join(env.work, 'new.md');
    await writeResult(f, '새 결과', write);
    flushWritten();
    const keys = Object.keys(ledger().files);
    expect(keys).toHaveLength(MAX_MARKS);
    expect(keys[0]).toBe('/옛/결과-1.md');
    expect(keys.at(-1)).toBe(pathKey(f));
  });

  it('깨진 기록은 옮겨 두고 새로 시작한다: 그때 있는 결과는 모르는 판이라 백업한다', async () => {
    const f = join(env.work, 'broken.md');
    await writeResult(f, '앱이 쓴 글', write);
    flushWritten();
    writeFileSync(join(env.data, WRITTEN_FILE), '{"v":1,"files":{"/a.md":{"size"');
    expect(await writeResult(f, '앱이 쓴 글 2', write)).toBe(`${f}.bak`);
    flushWritten();
    expect(readdirSync(env.data).some((n) => n.startsWith(`${WRITTEN_FILE}.broken-`))).toBe(true);
    expect(Object.keys(ledger().files)).toEqual([pathKey(f)]);
    expect(await writeResult(f, '앱이 쓴 글 3', write)).toBeUndefined();
  });
});

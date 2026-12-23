/** 40차 리뷰: 폴더 지켜보기·인쇄 오류 문구
 *  다시 걸 때 꺼져 있던 동안 들어온 문서 · 결과 폴더 안팎 겹침 · 그만 보기 뒤 결과 · 같은 수정 시각의 다른 내용 · 빈 자리 파일 · lp 오류 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
const calls = vi.hoisted(() => ({ list: [] as string[], slowMs: 0 }));
vi.mock('../src/core/converter/index.js', async (orig) => {
  const real = await orig<typeof import('../src/core/converter/index.js')>();
  return {
    ...real,
    convert: async (p: { path: string }) => {
      calls.list.push(p.path);
      if (p.path.includes('slow')) await new Promise((r) => setTimeout(r, calls.slowMs));
      const { size } = await import('node:fs').then((fs) => fs.statSync(p.path));
      if (!size) throw new Error('내용이 없는 빈 파일입니다.');
      return { content: `${p.path} ${size}` };
    },
  };
});

import { sendNotification } from '../src/infra/progress.js';
import { stopAllWatchers } from '../src/core/watch/index.js';
import { printFailReason } from '../src/core/print/index.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
type Ev = { ok: boolean; path: string; output_path?: string; error?: string };
const events = () => vi.mocked(sendNotification).mock.calls.filter(([m]) => m === 'watch_event').map(([, p]) => p as Ev);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => {
  const deadline = Date.now() + ms;
  while (!ok() && Date.now() < deadline) await sleep(100);
};
const reset = () => { vi.mocked(sendNotification).mockClear(); calls.list.length = 0; };

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe('40차: 폴더 지켜보기', () => {
  it('엔진이 다시 켜져 다시 걸 때 꺼져 있던 동안·꺼지기 직전 들어온 문서를 바꾼다 (지켜보기 전부터 있던 문서는 그대로)', async () => {
    const dir = join(env.base, 'rearm'); const out = join(env.base, 'rearm-out');
    mkdirSync(dir, { recursive: true });
    copyFileSync(SRC, join(dir, 'before.hwpx'));
    utimesSync(join(dir, 'before.hwpx'), new Date('2026-01-01'), new Date('2026-01-01'));
    reset();
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    const startedAt = (await call('watch_list')).find((w: { dir: string }) => w.dir === dir).started_at as string;
    copyFileSync(SRC, join(dir, 'A.hwpx'));
    await until(() => events().length > 0, 15_000);
    copyFileSync(SRC, join(dir, 'C.hwpx')); // 기다리는 1.5초 안에 엔진이 죽음
    await sleep(300);
    stopAllWatchers();
    copyFileSync(SRC, join(dir, 'B.hwpx')); // 꺼져 있던 동안
    await sleep(300);
    const { id } = await call('watch_start', { dir, out_dir: out, format: 'md', since: startedAt });
    try {
      await until(() => existsSync(join(out, 'B_hwpx.md')) && existsSync(join(out, 'C_hwpx.md')), 20_000);
      expect(existsSync(join(out, 'B_hwpx.md'))).toBe(true);
      expect(existsSync(join(out, 'C_hwpx.md'))).toBe(true);
      expect(existsSync(join(out, 'before_hwpx.md'))).toBe(false);
      expect(calls.list.filter((p) => p.endsWith('A.hwpx'))).toHaveLength(1); // 이미 결과가 있는 문서는 다시 하지 않는다
    } finally {
      await call('watch_stop', { id });
    }
  }, 60_000);

  it('그만 보기를 누르면 바꾸던 문서의 결과를 쓰지도 알리지도 않는다', async () => {
    const dir = join(env.base, 'stopping'); const out = join(env.base, 'stopping-out');
    mkdirSync(dir, { recursive: true });
    reset();
    calls.slowMs = 2000;
    const { id } = await call('watch_start', { dir, out_dir: out, format: 'md' });
    copyFileSync(SRC, join(dir, 'slow.hwpx'));
    await until(() => calls.list.length > 0, 15_000);
    expect(await call('watch_stop', { id })).toBe(true);
    await sleep(2500);
    calls.slowMs = 0;
    expect(events()).toHaveLength(0);
    expect(existsSync(join(out, 'slow_hwpx.md'))).toBe(false);
  }, 30_000);

  it('설정의 저장 폴더를 함께 쓰는 두 지켜보기는 결과 폴더가 안팎으로 겹치지 않는다 (같은 하위 경로 문서가 한 결과 파일에 덮였다)', async () => {
    const shared = join(env.base, 'shared-out');
    await call('update_settings', { settings: { convert: { output_dir: shared } } });
    const A = join(env.base, 'inbox'), B = join(env.base, 'reply');
    mkdirSync(join(A, 'reply'), { recursive: true }); mkdirSync(B, { recursive: true });
    reset();
    const w1 = await call('watch_start', { dir: A, format: 'md' });
    const w2 = await call('watch_start', { dir: B, format: 'md' });
    try {
      const outs = (await call('watch_list')).map((w: { out_dir: string }) => w.out_dir) as string[];
      expect(outs[0]).not.toBe(outs[1]);
      expect(outs[1].startsWith(outs[0]) || outs[0].startsWith(outs[1])).toBe(false);
      copyFileSync(SRC, join(A, 'reply', 'doc.hwpx'));
      copyFileSync(SRC, join(B, 'doc.hwpx'));
      await until(() => events().length >= 2, 15_000);
      const files = events().map((e) => e.output_path);
      expect(files[0]).not.toBe(files[1]);
      // 고른 결과 폴더가 다른 지켜보기의 결과 폴더 안이면 막는다
      const C = join(env.base, 'third');
      mkdirSync(C, { recursive: true });
      await expect(call('watch_start', { dir: C, out_dir: join(outs[0], 'sub') })).rejects.toThrow(/안팎으로 겹칩니다/);
    } finally {
      await call('watch_stop', { id: w1.id });
      await call('watch_stop', { id: w2.id });
      await call('update_settings', { settings: { convert: { output_dir: '' } } });
    }
  }, 40_000);

  it('수정 시각은 같고 내용(크기)이 다른 파일로 바뀌면 다시 바꾼다 (복사는 원본 수정 시각을 지킨다)', async () => {
    const dir = join(env.base, 'replace'); const out = join(env.base, 'replace-out');
    mkdirSync(dir, { recursive: true });
    reset();
    const { id } = await call('watch_start', { dir, out_dir: out, format: 'md' });
    try {
      const f = join(dir, 'doc.hwpx');
      const when = new Date('2026-01-01');
      // 끝 레코드가 있어야 다 써진 ZIP 문서다: 끝 없이 읽히는 방금 바뀐 문서는 쓰는 중으로 보고 미룬다(97차 8회차)
      const zip = (size: number, fill: number) => Buffer.concat([Buffer.alloc(size - 22, fill), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)]);
      writeFileSync(f, zip(1000, 1)); utimesSync(f, when, when);
      await until(() => events().length > 0, 15_000);
      const tmp = join(env.base, 'other.hwpx');
      writeFileSync(tmp, zip(2000, 2)); utimesSync(tmp, when, when);
      renameSync(tmp, f);
      await until(() => readFileSync(join(out, 'doc_hwpx.md'), 'utf8').endsWith(' 2000'), 20_000);
      expect(readFileSync(join(out, 'doc_hwpx.md'), 'utf8')).toMatch(/ 2000$/);
    } finally {
      await call('watch_stop', { id });
    }
  }, 40_000);

  it('이름만 먼저 생긴 빈 파일은 실패로 알리지 않고, 내용이 들어오면 바꾼다', async () => {
    const dir = join(env.base, 'placeholder'); const out = join(env.base, 'placeholder-out');
    mkdirSync(dir, { recursive: true });
    reset();
    const { id } = await call('watch_start', { dir, out_dir: out, format: 'md' });
    try {
      const f = join(dir, 'doc.hwpx');
      writeFileSync(f, '');
      await sleep(3500);
      expect(events()).toHaveLength(0);
      copyFileSync(SRC, f);
      await until(() => events().length > 0, 15_000);
      expect(events()[0]).toMatchObject({ ok: true, path: f });
    } finally {
      await call('watch_stop', { id });
    }
  }, 40_000);
});

describe('40차: 인쇄 오류 문구', () => {
  it('lp 의 흔한 까닭은 할 일로 알린다', () => {
    expect(printFailReason(new Error('Command failed: lp\nlp: Error - No default destination.'))).toMatch(/기본 프린터가 정해져 있지 않습니다/);
    expect(printFailReason(new Error('Command failed: lp -d X\nlp: The printer or class does not exist.'))).toMatch(/프린터를 찾을 수 없습니다/);
    expect(printFailReason(new Error('Command failed: lp\nlp: Destination "X" is not accepting jobs.'))).toMatch(/인쇄를 받지 않는 상태/);
    expect(printFailReason(new Error('Command failed: lp\nlp: something else'))).toMatch(/PDF로 저장한 뒤/);
  });
});

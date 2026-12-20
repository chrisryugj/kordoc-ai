/** 53차 리뷰: 폴더 지켜보기
 *  W1 엔진이 연달아 두 번 다시 켜지면 첫 정지 사이 들어온 문서를 영영 안 바꿈 · W2 꺼진 동안 수정 시각을 지킨 복사로 덮은 새 판
 *  W4 그만 보기가 바꾸던 문서의 읽기를 멈추지 않음 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
const calls = vi.hoisted(() => ({ list: [] as string[], signals: [] as Array<AbortSignal | undefined>, slowMs: 0 }));
vi.mock('../src/core/converter/index.js', async (orig) => {
  const real = await orig<typeof import('../src/core/converter/index.js')>();
  return {
    ...real,
    convert: async (p: { path: string }, signal?: AbortSignal) => {
      calls.list.push(p.path);
      calls.signals.push(signal);
      if (p.path.includes('slow')) await new Promise((r) => setTimeout(r, calls.slowMs));
      const { size } = await import('node:fs').then((fs) => fs.statSync(p.path));
      return { content: `${p.path} ${size}` };
    },
  };
});

import { stopAllWatchers } from '../src/core/watch/index.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const SRC2 = sample('4-보고서_디지털 행정 혁신 추진계획.hwpx');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => {
  const deadline = Date.now() + ms;
  while (!ok() && Date.now() < deadline) await sleep(100);
};
type Listed = { id: string; dir: string; started_at: string };
const listed = async (dir: string) => (await call<Listed[]>('watch_list')).find((w) => w.dir === dir)!;

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe('53차: 폴더 지켜보기', () => {
  it('W1 엔진이 연달아 두 번 다시 켜져도 첫 정지 사이 들어온 문서를 바꾼다 (다시 걸어도 처음 건 시각 그대로)', async () => {
    const dir = join(env.base, 'twice'); const out = join(env.base, 'twice-out');
    mkdirSync(dir, { recursive: true });
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    const first = (await listed(dir)).started_at;
    stopAllWatchers(); // 엔진이 죽음
    // 윈도 파일 시각은 시계 틱(약 16ms) 단위라 바로 넣으면 since 앞의 문서로 보일 수 있다(review55-watch 의 AFTER_SINCE)
    await sleep(100);
    copyFileSync(SRC, join(dir, 'B.hwpx')); // 꺼져 있던 동안 들어옴
    await sleep(50);
    await call('watch_start', { dir, out_dir: out, format: 'md', since: first }); // 화면이 다시 건다
    const second = (await listed(dir)).started_at; // 화면은 이 값을 기억한다
    stopAllWatchers(); // 첫 다시 훑기(5초) 전에 또 죽음
    await sleep(50);
    const { id } = await call('watch_start', { dir, out_dir: out, format: 'md', since: second });
    try {
      await until(() => existsSync(join(out, 'B_hwpx.md')), 20_000);
      expect(existsSync(join(out, 'B_hwpx.md'))).toBe(true);
      expect(second).toBe(first);
    } finally {
      await call('watch_stop', { id });
    }
  }, 40_000);

  it('W2 엔진이 꺼진 동안 수정 시각을 지킨 복사(USB)로 덮은 새 판도 다시 걸 때 바꾼다', async () => {
    const dir = join(env.base, 'usb'); const out = join(env.base, 'usb-out');
    mkdirSync(dir, { recursive: true });
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    const since = (await listed(dir)).started_at;
    const doc = join(dir, 'A.hwpx');
    const res = join(out, 'A_hwpx.md');
    copyFileSync(SRC, doc);
    await until(() => existsSync(res), 20_000);
    expect(readFileSync(res, 'utf-8')).toBe(`${doc} ${statSync(SRC).size}`);
    stopAllWatchers();
    // 새 판(다른 내용)을 옛 수정 시각 그대로 덮는다: 수정 시각이 결과 파일보다 이르다
    copyFileSync(SRC2, doc);
    utimesSync(doc, new Date('2026-01-01'), new Date('2026-01-01'));
    await sleep(50);
    const { id } = await call('watch_start', { dir, out_dir: out, format: 'md', since });
    try {
      await until(() => readFileSync(res, 'utf-8') === `${doc} ${statSync(SRC2).size}`, 20_000);
      expect(readFileSync(res, 'utf-8')).toBe(`${doc} ${statSync(SRC2).size}`);
    } finally {
      await call('watch_stop', { id });
    }
  }, 60_000);

  it('W4 그만 보기를 누르면 바꾸던 문서의 읽기(OCR)도 멈춘다', async () => {
    const dir = join(env.base, 'stop'); const out = join(env.base, 'stop-out');
    mkdirSync(dir, { recursive: true });
    calls.slowMs = 4000;
    const { id } = await call('watch_start', { dir, out_dir: out, format: 'md' });
    const doc = join(dir, 'slow.hwpx');
    copyFileSync(SRC, doc);
    try {
      await until(() => calls.list.includes(doc), 20_000);
      const signal = calls.signals[calls.list.indexOf(doc)];
      expect(signal?.aborted).toBe(false);
      await call('watch_stop', { id });
      expect(signal?.aborted).toBe(true);
    } finally {
      calls.slowMs = 0;
      await call('watch_stop', { id });
    }
  }, 40_000);
});

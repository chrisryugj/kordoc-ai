/** 60차 리뷰 M3: 지켜보기 재시작 고리 방지가 건너뛴 사실을 잊었다. 엔진을 두 번 죽인 문서를 건너뛸 때 watch-converting.json 기록을
 *  지워, 그 뒤 다른 까닭으로 엔진이 또 다시 켜지면 결과 없는 그 문서를 처음 보는 문서로 다시 열었다(엔진이 또 죽는다).
 *  건너뛴 판은 기록에 남겨 since 로 다시 걸 때마다 건너뛰고, 다시 저장해 판이 바뀔 때만 지운다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../src/infra/progress.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/progress.js')>()),
  sendProgress: vi.fn(),
  sendNotification: vi.fn(),
}));
const calls = vi.hoisted(() => [] as string[]);
vi.mock('../src/core/converter/index.js', async (orig) => {
  const real = await orig<typeof import('../src/core/converter/index.js')>();
  return {
    ...real,
    // 이름에 crash 가 든 문서는 바꾸다 엔진이 죽은 것처럼 끝나지 않는다
    convert: async (p: { path: string }) => {
      calls.push(p.path);
      if (p.path.includes('crash')) return new Promise(() => {});
      return { content: `${p.path} 바꿈` };
    },
  };
});

import { stopAllWatchers } from '../src/core/watch/index.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(100); };
const count = (p: string) => calls.filter((c) => c === p).length;
/** 기다림 상한(다시 훑기 5초·디바운스보다 넉넉히). 바꾸기 시작 기록까지 본 뒤 다음 단계로 */
const WAIT = 40_000;
/** since 를 받은 뒤 문서를 넣기 전에 쉰다: 윈도 파일 시각은 시계 틱(약 16ms) 단위라 since 직후 복사한 문서가 since 앞의 문서로 보여
 *  다시 건 지켜보기가 다시 열지 않았다(review55-watch 의 AFTER_SINCE 와 같은 까닭) */
const AFTER_SINCE = 100;

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
const record = (): Record<string, { ver: string; tries: number }> => {
  const f = join(env.data, 'watch-converting.json');
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf-8')) : {};
};

describe('60차 M3: 건너뛴 문서는 다음 다시 켜기에도 건너뛴다', () => {
  it('건너뛴 판은 기록에 남아 또 다시 걸어도 열지 않고, 다시 저장하면 다시 해 본다', async () => {
    const dir = join(env.base, 'in'); const out = join(env.base, 'in-out');
    mkdirSync(dir, { recursive: true });
    const crash = join(dir, 'crash.hwpx');
    const { id } = await call<{ id: string }>('watch_start', { dir, out_dir: out, format: 'md' });
    const since = (await call<Array<{ id: string; started_at: string }>>('watch_list')).find((w) => w.id === id)!.started_at;
    await sleep(AFTER_SINCE);
    copyFileSync(SRC, crash);
    await until(() => count(crash) === 1 && record()[crash]?.tries === 1, WAIT);
    stopAllWatchers(); // 1번째로 죽음
    await call('watch_start', { dir, out_dir: out, format: 'md', since });
    await until(() => count(crash) === 2 && record()[crash]?.tries === 2, WAIT);
    stopAllWatchers(); // 2번째로 죽음
    const third = await call<{ skipped?: string[] }>('watch_start', { dir, out_dir: out, format: 'md', since });
    expect(third.skipped).toEqual([crash]);
    expect(record()[crash]?.tries).toBe(2);
    stopAllWatchers(); // 다른 까닭(다른 큰 문서·멈춤 감시)으로 엔진이 또 다시 켜짐

    const fourth = await call<{ skipped?: string[] }>('watch_start', { dir, out_dir: out, format: 'md', since });
    expect(fourth.skipped).toEqual([crash]);
    // 다시 훑기(5초)·디바운스가 지나도 열지 않는다
    await sleep(8000);
    expect(count(crash)).toBe(2);
    expect(record()[crash]?.tries).toBe(2);

    // 사용자가 고쳐 저장해 판이 바뀌면 기록을 새 판으로 바꾸고 다시 해 본다
    appendFileSync(crash, Buffer.from([0]));
    await until(() => count(crash) === 3, WAIT);
    expect(count(crash)).toBe(3);
    expect(record()[crash]?.tries).toBe(1);
    stopAllWatchers();
  }, 240_000);

  it('엔진이 꺼진 사이 다시 저장한 판은 기록을 지우고 다시 해 본다', async () => {
    const dir = join(env.base, 'resave'); const out = join(env.base, 'resave-out');
    mkdirSync(dir, { recursive: true });
    const crash = join(dir, 'crash-2.hwpx');
    const { id } = await call<{ id: string }>('watch_start', { dir, out_dir: out, format: 'md' });
    const since = (await call<Array<{ id: string; started_at: string }>>('watch_list')).find((w) => w.id === id)!.started_at;
    await sleep(AFTER_SINCE);
    copyFileSync(SRC, crash);
    await until(() => count(crash) === 1 && record()[crash]?.tries === 1, WAIT);
    stopAllWatchers();
    await call('watch_start', { dir, out_dir: out, format: 'md', since });
    await until(() => count(crash) === 2 && record()[crash]?.tries === 2, WAIT);
    stopAllWatchers();
    expect((await call<{ skipped?: string[] }>('watch_start', { dir, out_dir: out, format: 'md', since })).skipped).toEqual([crash]);
    stopAllWatchers();
    appendFileSync(crash, Buffer.from([0])); // 꺼진 사이 다시 저장
    const again = await call<{ skipped?: string[] }>('watch_start', { dir, out_dir: out, format: 'md', since });
    expect(again.skipped).toBeUndefined();
    await until(() => count(crash) === 3, WAIT);
    expect(count(crash)).toBe(3);
    expect(record()[crash]?.tries).toBe(1);
    stopAllWatchers();
  }, 240_000);
});

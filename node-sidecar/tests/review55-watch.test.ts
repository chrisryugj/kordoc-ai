/** 55차 리뷰 중간1: 엔진 다시 켜기 고리의 엔진 쪽
 *  바꾸다 엔진을 죽인 문서는 결과가 없어, 다시 켜질 때 화면이 since 로 다시 건 지켜보기가 그 문서를 또 열어 엔진을 또 죽였다.
 *  바꾸기 전에 앱 데이터에 적어 두고, 다시 걸 때 남아 있으면 한 번만 다시 해 본 뒤 건너뛰고 알린다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const notes = vi.hoisted(() => [] as Array<{ method: string; params: Record<string, unknown> }>);
vi.mock('../src/infra/progress.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/progress.js')>()),
  sendProgress: vi.fn(),
  sendNotification: vi.fn((method: string, params: Record<string, unknown>) => { notes.push({ method, params }); }),
}));
const calls = vi.hoisted(() => [] as string[]);
vi.mock('../src/core/converter/index.js', async (orig) => {
  const real = await orig<typeof import('../src/core/converter/index.js')>();
  return {
    ...real,
    // 이름에 crash 가 든 문서는 바꾸다 엔진이 죽은 것처럼 끝나지 않는다 (finally 도 돌지 않는다)
    convert: async (p: { path: string }) => {
      calls.push(p.path);
      if (p.path.includes('crash')) return new Promise(() => {});
      return { content: `${p.path} 바꿈` };
    },
  };
});

import { SKIPPED_CRASH, stopAllWatchers } from '../src/core/watch/index.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => {
  const deadline = Date.now() + ms;
  while (!ok() && Date.now() < deadline) await sleep(100);
};
const count = (path: string) => calls.filter((c) => c === path).length;
/** 기다림 상한(다시 훑기 5초·디바운스보다 넉넉히). 바꾸기 시작 기록까지 본다 */
const WAIT = 40_000;
/** since 를 받은 뒤 문서를 넣기 전에 쉰다. 윈도 파일 시각은 시계 틱(약 16ms) 단위라 since 직후 복사한 문서의 만든 시각·바뀐 시각이
 *  since 보다 앞설 수 있고(복사는 수정 시각을 원본 그대로 둔다), 그러면 다시 건 지켜보기가 그 문서를 다시 열지 않았다
 *  (윈도 CI 에서 "expected 1 to be 2", 기다림을 15초에서 40초로 늘려도 같았다) */
const AFTER_SINCE = 100;

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
const record = (): Record<string, { ver: string; tries: number }> => {
  const f = join(env.data, 'watch-converting.json');
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf-8')) : {};
};

describe('55차: 바꾸다 엔진을 죽인 문서', () => {
  it('한 번만 다시 해 보고, 또 죽으면 건너뛰고 알린다. 다른 문서는 계속 바꾸고, 다시 저장한 판은 다시 해 본다', async () => {
    const dir = join(env.base, 'in'); const out = join(env.base, 'in-out');
    mkdirSync(dir, { recursive: true });
    const crash = join(dir, 'crash.hwpx');
    const good = join(dir, 'good.hwpx');

    // 1. 지켜보기 중에 들어온 문서를 바꾸다 엔진이 죽는다: 바꾸기 전에 적어 둔 기록이 남는다
    const { id: first } = await call<{ id: string }>('watch_start', { dir, out_dir: out, format: 'md' });
    const since = (await call<Array<{ id: string; started_at: string }>>('watch_list')).find((w) => w.id === first)!.started_at;
    await sleep(AFTER_SINCE);
    copyFileSync(SRC, crash);
    await until(() => count(crash) === 1 && record()[crash]?.tries === 1, WAIT);
    expect(count(crash)).toBe(1);
    expect(record()[crash]?.tries).toBe(1);
    stopAllWatchers(); // 엔진이 죽음 (기록은 그대로)

    // 2. 다시 켜진 엔진에 화면이 since 로 다시 건다: 한 번은 다시 해 본다 (또 죽음)
    const again = await call<{ id: string; skipped?: string[] }>('watch_start', { dir, out_dir: out, format: 'md', since });
    expect(again.skipped).toBeUndefined();
    await until(() => count(crash) === 2 && record()[crash]?.tries === 2, WAIT);
    expect(count(crash)).toBe(2);
    expect(record()[crash]?.tries).toBe(2);
    stopAllWatchers();

    // 3. 또 다시 걸면 그 문서는 건너뛰고 알린다. 그사이 들어온 다른 문서는 바꾼다
    copyFileSync(SRC, good);
    notes.length = 0;
    const third = await call<{ id: string; skipped?: string[] }>('watch_start', { dir, out_dir: out, format: 'md', since });
    expect(third.skipped).toEqual([crash]);
    expect(notes).toContainEqual({ method: 'watch_event', params: { id: third.id, path: crash, ok: false, error: SKIPPED_CRASH } });
    // 건너뛴 판의 기록은 남긴다 (60차 M3: 지우면 다음 다시 켜기가 그 문서를 또 열었다)
    expect(record()[crash]?.tries).toBe(2);
    await until(() => existsSync(join(out, 'good_hwpx.md')), WAIT);
    expect(existsSync(join(out, 'good_hwpx.md'))).toBe(true);
    await sleep(500);
    expect(count(crash), '건너뛴 문서를 또 열었다 (엔진 다시 켜기 고리)').toBe(2);
    // 바꾼 문서는 기록에서 지운다
    expect(record()[good]).toBeUndefined();

    // 4. 사용자가 고쳐 저장해 판이 바뀌면 처음부터 다시 해 본다
    appendFileSync(crash, Buffer.from([0]));
    await until(() => count(crash) === 3 && record()[crash]?.tries === 1, WAIT);
    expect(count(crash)).toBe(3);
    expect(record()[crash]?.tries).toBe(1);
    stopAllWatchers();
  }, 240_000);

  it('since 없이 새로 건 지켜보기는 남은 기록을 보지 않는다 (처음부터 있던 문서는 바꾸지 않는다)', async () => {
    const dir = join(env.base, 'fresh'); const out = join(env.base, 'fresh-out');
    mkdirSync(dir, { recursive: true });
    const crash = join(dir, 'crash-old.hwpx');
    copyFileSync(SRC, crash);
    const r = await call<{ id: string; skipped?: string[] }>('watch_start', { dir, out_dir: out, format: 'md' });
    expect(r.skipped).toBeUndefined();
    await call('watch_stop', { id: r.id });
  });
});

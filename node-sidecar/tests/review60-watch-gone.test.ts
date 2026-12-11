/** 60차 리뷰 L4: 지켜보기의 원본 기록(seen·done·locked)이 원본을 지우거나 이름을 바꿔도 지켜보는 내내 쌓였다.
 *  지운 원본의 기록은 다시 훑기에서 버린다(같은 판을 다시 넣으면 새 문서로 바꾼다). 결과 파일은 사용자 폴더의 파일이라
 *  지우지 않는다. 바꾸다 엔진을 죽여 건너뛴 문서의 기록(watch-converting.json)도 원본이 없어지면 지운다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
const calls = vi.hoisted(() => [] as string[]);
vi.mock('../src/core/converter/index.js', async (orig) => {
  const real = await orig<typeof import('../src/core/converter/index.js')>();
  return { ...real, convert: async (p: { path: string }) => { calls.push(p.path); return { content: `${p.path} 바꿈` }; } };
});

import { stopAllWatchers } from '../src/core/watch/index.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const SRC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(100); };
const count = (p: string) => calls.filter((c) => c === p).length;

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
const recordFile = () => join(env.data, 'watch-converting.json');
const record = (): Record<string, { ver: string; tries: number }> => (existsSync(recordFile()) ? JSON.parse(readFileSync(recordFile(), 'utf-8')) : {});

describe('60차 L4: 지운 원본의 지켜보기 기록', () => {
  it('지우거나 이름을 바꾼 원본의 기록을 버린다: 같은 판을 다시 넣으면 새 문서로 바꾸고, 결과 파일은 남긴다', async () => {
    const dir = join(env.base, 'gone'); const out = join(env.base, 'gone-out');
    mkdirSync(dir, { recursive: true });
    const a = join(dir, 'a.hwpx'); const b = join(dir, 'b.hwpx');
    await call('watch_start', { dir, out_dir: out, format: 'md' });
    copyFileSync(SRC, a);
    await until(() => existsSync(join(out, 'a_hwpx.md')), 15_000);
    expect(count(a)).toBe(1);
    // 이름 바꾸기: 새 이름은 새 문서로 바꾼다 (원래 이름의 결과는 지우지 않는다)
    renameSync(a, b);
    await until(() => count(b) === 1, 15_000);
    await sleep(6000); // 다시 훑기(5초) 한 번 더: a 의 기록을 버린다
    // 같은 판(수정 시각·크기 그대로)을 원래 이름으로 되돌리면 기록이 남았을 때는 "이미 바꾼 판"으로 보고 넘겼다
    renameSync(b, a);
    await until(() => count(a) === 2, 15_000);
    expect(count(a)).toBe(2);
    expect(existsSync(join(out, 'a_hwpx.md'))).toBe(true);
    expect(existsSync(join(out, 'b_hwpx.md'))).toBe(true); // 지운(이름 바꾼) 원본의 결과도 사용자 파일이라 둔다
    stopAllWatchers();
  }, 60_000);

  it('건너뛴 문서의 기록은 원본을 지우면 지운다 (다시 걸 때·다시 훑을 때)', async () => {
    const dir = join(env.base, 'skipgone'); const out = join(env.base, 'skipgone-out');
    mkdirSync(dir, { recursive: true });
    const kept = join(dir, 'kept.hwpx');
    copyFileSync(SRC, kept);
    const st = statSync(kept);
    const missing = join(dir, 'missing.hwpx');
    const elsewhere = join(env.base, 'other-folder', 'x.hwpx');
    writeFileSync(recordFile(), JSON.stringify({
      [kept]: { ver: `${st.mtimeMs}:${st.size}`, tries: 2 },
      [missing]: { ver: '1:1', tries: 2 },
      [elsewhere]: { ver: '1:1', tries: 2 },
    }));
    const since = new Date(Date.now() - 60_000).toISOString();
    const r = await call<{ skipped?: string[] }>('watch_start', { dir, out_dir: out, format: 'md', since });
    expect(r.skipped).toEqual([kept]);
    // 꺼진 사이 지운 이 폴더의 문서는 지우고, 다른 폴더의 기록은 그대로
    expect(Object.keys(record()).sort()).toEqual([elsewhere, kept].sort());
    // 지켜보는 동안 지우면 다음 다시 훑기에서 지운다
    unlinkSync(kept);
    await until(() => !(kept in record()), 15_000);
    expect(Object.keys(record())).toEqual([elsewhere]);
    expect(count(kept)).toBe(0);
    stopAllWatchers();
  }, 60_000);
});

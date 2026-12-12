/** 64차: 명부로 여러 장 만들기에서 저장 위치를 고르면 결과가 그 폴더에 바로 쏟아졌다 → 고른 폴더 아래 하위 폴더에 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe('명부 결과 폴더', () => {
  it('고른 저장 위치 아래 하위 폴더에 만든다', async () => {
    const csv = join(env.work, '참석자.csv');
    writeFileSync(csv, '제목\n첫째\n둘째\n');
    const chosen = join(env.out, '고른 폴더');
    const r = await call('mail_merge', { template: 'gian', data_path: csv, output_dir: chosen });
    expect(r.outputs).toHaveLength(2);
    expect(dirname(r.output_dir)).toBe(chosen);
    expect(basename(r.output_dir)).toContain('참석자');
    for (const o of r.outputs) expect(dirname(o)).toBe(r.output_dir);
    // 고른 폴더에는 하위 폴더 하나만
    expect(readdirSync(chosen).map((n) => statSync(join(chosen, n)).isDirectory())).toEqual([true]);
    // 한 번 더 하면 새 하위 폴더 (앞 결과와 섞이지 않게)
    const again = await call('mail_merge', { template: 'gian', data_path: csv, output_dir: chosen });
    expect(again.output_dir).not.toBe(r.output_dir);
  }, 60_000);
});

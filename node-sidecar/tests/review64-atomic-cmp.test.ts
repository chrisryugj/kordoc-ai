/** 64차: 결과 파일 제자리 쓰기 (비교 대조표·신구조문대비표·블록 고치기 저장).
 *  writeFile 로 결과 이름에 바로 써서 쓰다 끊기면(공간 부족·꺼짐) 반쪽 결과가 그 이름으로 남았다 → atomicWriteFile(옆에 다 쓴 뒤 바꿔 넣기) */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const io = vi.hoisted(() => ({ failIn: '' }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  const writeFile = async (path: Parameters<typeof real.writeFile>[0], data: string | Uint8Array, opts?: Parameters<typeof real.writeFile>[2]) => {
    if (io.failIn && String(path).startsWith(io.failIn)) {
      const buf = Buffer.from(data);
      await real.writeFile(path, buf.subarray(0, buf.length >> 1));
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }
    return real.writeFile(path, data, opts);
  };
  return { ...real, writeFile, default: { ...real, writeFile } };
});
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { sample, setupEnv } from './doc-helpers.js';
const { compareDocs, compareHwpx } = await import('../src/core/comparator/index.js');
const { patchBlocks } = await import('../src/core/fill/index.js');

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
/** 결과 이름의 파일은 없어야 하고, 폴더에 반쪽 파일이 남지 않는다 */
const failing = async (name: string, run: (dir: string) => Promise<unknown>) => {
  const dir = join(env.out, name);
  mkdirSync(dir, { recursive: true });
  io.failIn = dir;
  try {
    await expect(run(dir)).rejects.toThrow(/ENOSPC/);
  } finally {
    io.failIn = '';
  }
  expect(readdirSync(dir)).toEqual([]);
};
const OLD = sample('2-결재전점검_연습.hwpx');
const NEW = sample('4-보고서_디지털 행정 혁신 추진계획.hwpx');

describe('결과 파일은 다 쓴 뒤 바꿔 넣는다', () => {
  it('비교 대조표 저장', async () => {
    await failing('cmp', (dir) => compareDocs({ old_path: OLD, new_path: NEW, export: 'html', output_path: join(dir, '대조표.html') }));
  });
  it('신구조문대비표', async () => {
    await failing('cmphwpx', (dir) => compareHwpx({ old_path: OLD, new_path: NEW, output_path: join(dir, '대비표.hwpx') }));
  });
  it('블록 고치기 저장', async () => {
    await failing('patch', (dir) => patchBlocks({ input_path: NEW, edits: [{ index: 0, text: '고친 제목' }] as never, output_path: join(dir, '고침.hwpx') }));
    expect(existsSync(join(env.out, 'patch', '고침.hwpx'))).toBe(false);
  });
});

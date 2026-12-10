/** 57차 리뷰 L10: 공문 만들기(generate_hwpx)는 결과를 제자리로 바로 써서(writeFile), 쓰다 끊기면(공간 부족·드라이브 끊김)
 *  반쪽 HWPX 가 결과 이름으로 남았다. 옆에 다 쓴 뒤 빈 이름에만 붙인다 */

import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, readdirSync } from 'node:fs';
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

import { generateHwpx } from '../src/core/gongmun/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r57-gen-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });

describe('generate_hwpx: 쓰다 끊기면 반쪽 결과를 남기지 않는다', () => {
  it('공간 부족이면 오류만 내고 폴더는 비어 있다', async () => {
    const out = join(dir, 'out');
    mkdirSync(out);
    io.failIn = out;
    try {
      await expect(generateHwpx({ markdown: '# 가온시 행정 혁신 계획\n\n1. 추진 배경\n', preset: 'report', output_path: join(out, '계획.hwpx') } as never)).rejects.toThrow(/ENOSPC/);
    } finally {
      io.failIn = '';
    }
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);

  it('쓸 수 있으면 그대로 만든다', async () => {
    const out = join(dir, 'ok');
    mkdirSync(out);
    const r = await generateHwpx({ markdown: '# 가온시 행정 혁신 계획\n\n1. 추진 배경\n', preset: 'report', output_path: join(out, '계획.hwpx') } as never);
    expect(readdirSync(out)).toEqual(['계획.hwpx']);
    expect(r.output_path).toBe(join(out, '계획.hwpx'));
  }, 60_000);
});

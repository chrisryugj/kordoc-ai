/** 60차 리뷰 L7: 글자 읽기(OCR) 결과 .md 도 제자리로 바로 써서, 쓰다 엔진이 꺼지면 결과 이름에 반쪽 글이 남았다.
 *  OCR 모델·내려받기를 부르지 않게 kordoc 읽기는 가짜로 둔다 */

import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const io = vi.hoisted(() => ({ hangIn: '', hung: 0 }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  const writeFile = async (path: Parameters<typeof real.writeFile>[0], data: string | Uint8Array, opts?: Parameters<typeof real.writeFile>[2]) => {
    if (io.hangIn && String(path).startsWith(io.hangIn)) {
      const buf = Buffer.from(data);
      await real.writeFile(path, buf.subarray(0, buf.length >> 1));
      io.hung++;
      return new Promise<void>(() => {});
    }
    return real.writeFile(path, data, opts);
  };
  return { ...real, writeFile, default: { ...real, writeFile } };
});
vi.mock('kordoc', async (orig) => ({
  ...(await orig<typeof import('kordoc')>()),
  parse: async () => ({ success: true, markdown: `# 읽은 글\n\n${'스캔한 공문 본문 '.repeat(200)}`, pageCount: 1 }),
}));
vi.mock('../src/core/ocr/models.js', () => ({ gatedOcr: async (o: object) => o }));
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn() }));

import { ocr } from '../src/core/ocr/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r60-ocr-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('60차 L7: OCR 결과를 원자적으로 쓴다', () => {
  it('쓰다 꺼져도 결과 이름에 반쪽 글이 남지 않는다', async () => {
    const src = join(dir, '스캔.pdf');
    writeFileSync(src, '%PDF-1.4 가짜');
    const out = join(dir, 'out');
    mkdirSync(out);
    io.hangIn = out;
    void ocr({ input_path: src, output_path: join(out, '스캔.md') }, new AbortController().signal).catch(() => undefined);
    for (let i = 0; i < 200 && !io.hung; i++) await sleep(50);
    io.hangIn = '';
    expect(io.hung).toBe(1);
    expect(readdirSync(out).filter((n) => !n.endsWith('.tmp') && statSync(join(out, n)).size > 0)).toEqual([]);
  });
});

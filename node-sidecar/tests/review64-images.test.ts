/** 64차 리뷰 L-그림: 그림 크기·용량 줄이기와 그림을 한글로(images_to_hwpx).
 *  화소 상한 오류가 영어("Input image exceeds pixel limit"), BMP 를 받아 놓고 늘 실패, 줄이지 않은 작은 그림에도 "_1920px" 이름,
 *  그림을 한글로 바꿀 때 장수 상한이 없어 60장에 89MB·43초 */

import { describe, it, expect } from 'vitest';
import { writeFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r64-img-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { imageResizeBatch, imagesToHwpx } = await import('../src/core/images/index.js');
const { errorText } = await import('../src/core/errors.js');

const dir = tempDir('kordoc-ai-r64-img-');
const ac = () => new AbortController().signal;

/** 압축 없는 BMP. bpp 24 는 화소마다 BGR, 8 은 색 256개 팔레트 */
function bmp(w: number, h: number, bpp: 24 | 8): Buffer {
  const stride = Math.ceil((w * bpp) / 32) * 4;
  const pal = bpp === 8 ? 256 * 4 : 0;
  const off = 54 + pal;
  const b = Buffer.alloc(off + stride * h);
  b.write('BM', 0); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(off, 10); b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(bpp, 28); b.writeUInt32LE(stride * h, 34);
  if (bpp === 8) { b.writeUInt32LE(0xff0000, 54 + 7 * 4); b.fill(7, off); } // 7번 색 = 빨강(파랑·초록·빨강 차례: 00 00 ff)
  else for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = off + y * stride + x * 3; b[p] = 0; b[p + 1] = 0; b[p + 2] = 255; }
  return b;
}

function crc32(buf: Buffer): number { let c = ~0; for (const x of buf) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; }
function chunk(type: string, data: Buffer): Buffer {
  const t = Buffer.from(type, 'latin1'); const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]);
}

describe('L-그림', () => {
  it('화소 상한을 넘는 그림은 한국어 할 일 문장', async () => {
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(20000, 0); ihdr.writeUInt32BE(20000, 4); ihdr[8] = 8; ihdr[9] = 2;
    const big = join(dir, 'big.png');
    writeFileSync(big, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(100))), chunk('IEND', Buffer.alloc(0))]));
    const r = await imageResizeBatch({ paths: [big], scale: 50 }, ac());
    expect(r.results[0].ok).toBe(false);
    expect(r.results[0].error).toMatch(/20,000.*화소.*줄여/);
    const msg = await imagesToHwpx({ paths: [big], output_dir: dir }, ac()).then(() => 'OK', (e: unknown) => errorText(e));
    expect(msg).toMatch(/화소.*줄여/);
  });

  it('BMP(24비트·8비트 팔레트)도 줄이고 한글 문서에 넣는다', async () => {
    const a = join(dir, 'a.bmp');
    const p = join(dir, 'p.bmp');
    writeFileSync(a, bmp(64, 64, 24));
    writeFileSync(p, bmp(30, 20, 8));
    const r = await imageResizeBatch({ paths: [a, p], scale: 50, output_dir: join(dir, 'bmp-out') }, ac());
    expect(r.results.map((x) => x.ok)).toEqual([true, true]);
    const out = r.results[0].output_path!;
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([32, 32]);
    const { data } = await sharp(r.results[1].output_path!).raw().toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(200); // 빨강
    expect(data[2]).toBeLessThan(60);
    const h = await imagesToHwpx({ paths: [a, p], output_dir: dir }, ac());
    expect(h.count).toBe(2);
    expect(h.failed).toEqual([]);
  });

  it('긴 변을 줄이지 않은 작은 그림에는 크기를 붙이지 않는다', async () => {
    const small = join(dir, '작은.png');
    const gif = join(dir, '작은움짤.gif');
    writeFileSync(small, await sharp({ create: { width: 100, height: 80, channels: 3, background: '#888' } }).png().toBuffer());
    writeFileSync(gif, await sharp({ create: { width: 100, height: 80, channels: 3, background: '#888' } }).gif().toBuffer());
    const r = await imageResizeBatch({ paths: [small, gif], max_edge: 1920, output_dir: join(dir, 'small-out') }, ac());
    // 같은 형식이면 만들지 않고 알린다, 형식이 바뀌는 그림은 크기 없는 이름으로
    expect(r.results[0].ok).toBe(true);
    expect(r.results[0].output_path).toBeUndefined();
    expect(r.results[0].note).toMatch(/1920px.*그대로/);
    expect(basename(r.results[1].output_path!)).toMatch(/^작은움짤\.(png|jpg)$/);
    expect(existsSync(r.results[1].output_path!)).toBe(true);
  });

  it('그림을 한글로: 장수 상한을 넘으면 읽기 전에 한국어로 거절', async () => {
    const paths = Array.from({ length: 51 }, (_, i) => join(dir, `사진_${i + 1}.jpg`));
    const msg = await imagesToHwpx({ paths, output_dir: dir }, ac()).then(() => 'OK', (e: unknown) => errorText(e));
    expect(msg).toMatch(/50장까지.*51장.*나눠/);
  });
});

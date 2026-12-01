/** 그림 다루기 — 여러 장을 한글 문서 하나로, 크기·용량 줄이기 (우클릭 그림 동작) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import sharp from 'sharp';
import { parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let dir: string;
let photo: string;
let logo: string;
let small: string;
let turned: string;

/** 잡음이 섞인 사진 비슷한 그림 (단색은 JPEG 가 너무 작아 줄이기를 시험할 수 없다) */
async function noisy(w: number, h: number): Promise<Buffer> {
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) % 251;
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
}

beforeAll(async () => {
  const env = setupEnv();
  dir = join(env.work, '현장 사진');
  mkdirSync(dir, { recursive: true });
  photo = join(dir, '01_현장_전경.jpg');
  writeFileSync(photo, await noisy(3000, 2000));
  logo = join(dir, '02_기관_로고.png');
  writeFileSync(logo, await sharp({ create: { width: 400, height: 200, channels: 4, background: { r: 0, g: 80, b: 160, alpha: 0.5 } } }).png().toBuffer());
  small = join(dir, '03_작은_그림.jpg');
  writeFileSync(small, await sharp({ create: { width: 60, height: 40, channels: 3, background: '#888' } }).jpeg({ quality: 30 }).toBuffer());
  // 휴대폰 세로 사진: 저장은 가로(1200×800)인데 EXIF 방향 6 이라 세워 보면 800×1200
  turned = join(dir, '04_세로_사진.jpg');
  writeFileSync(turned, await sharp(await noisy(1200, 800)).withMetadata({ orientation: 6 }).jpeg().toBuffer());
}, 60_000);

describe('images_to_hwpx', () => {
  it('그림마다 실제 그림과 파일 이름을 넣고, 큰 사진은 줄여 넣는다', async () => {
    const r = await call('images_to_hwpx', { paths: [photo, logo, turned], output_dir: join(dir, '..', '결과') });
    expect(r.count).toBe(3);
    expect(r.failed).toEqual([]);
    expect(r.output_path).toMatch(/01_현장_전경_외2건_그림\.hwpx$/);
    const zip = await JSZip.loadAsync(readFileSync(r.output_path));
    const bins = Object.keys(zip.files).filter((n) => /^BinData\//i.test(n) && !zip.files[n].dir);
    expect(bins).toHaveLength(3);
    // 3000×2000 사진은 긴 변 2000px 로 줄여 넣는다
    const big = await Promise.all(bins.map(async (n) => sharp(await zip.file(n)!.async('nodebuffer')).metadata()));
    expect(Math.max(...big.map((m) => Math.max(m.width ?? 0, m.height ?? 0)))).toBeLessThanOrEqual(2000);
    const md = await parse(readFileSync(r.output_path));
    expect(md.success && md.markdown).toContain('01_현장_전경');
    expect(md.success && md.markdown).toContain('02_기관_로고');
  }, 60_000);

  it('그림이 아닌 파일은 빼고 알린다, 하나도 못 넣으면 오류', async () => {
    const bad = join(dir, '깨진.jpg');
    writeFileSync(bad, 'not an image');
    const r = await call('images_to_hwpx', { paths: [bad, small], output_dir: join(dir, '..', '결과') });
    expect(r.count).toBe(1);
    expect(r.failed.map((f: { path: string }) => f.path)).toEqual([bad]);
    await expect(call('images_to_hwpx', { paths: [bad], output_dir: join(dir, '..', '결과') })).rejects.toThrow(/하나도 넣지 못했습니다/);
  }, 60_000);
});

describe('image_resize_batch', () => {
  const out = () => join(dir, '..', '줄인 그림');

  it('용량 줄이기: 긴 변 1920px 로 줄이고 형식을 지킨다. 이미 작은 그림은 만들지 않는다', async () => {
    const r = await call('image_resize_batch', { paths: [photo, logo, small], shrink: true, output_dir: out() });
    const [a, b, c] = r.results;
    expect(a.ok && a.output_path).toMatch(/01_현장_전경_줄임\.jpg$/);
    const m = await sharp(a.output_path).metadata();
    expect([m.width, m.height]).toEqual([1920, 1280]);
    expect(statSync(a.output_path).size).toBeLessThan(statSync(photo).size);
    expect(b.ok).toBe(true);
    if (b.output_path) expect(b.output_path).toMatch(/\.png$/);
    expect(c).toMatchObject({ ok: true, note: expect.stringMatching(/줄일 것 없음/) });
    expect(c.output_path).toBeUndefined();
  }, 60_000);

  it('크기 바꾸기: 비율·긴 변, 사진 방향(EXIF)대로 세운다', async () => {
    const half = await call('image_resize_batch', { paths: [photo], scale: 50, output_dir: out() });
    expect(half.results[0].output_path).toMatch(/_50%\.jpg$/);
    expect((await sharp(half.results[0].output_path).metadata()).width).toBe(1500);
    const edge = await call('image_resize_batch', { paths: [turned], max_edge: 600, output_dir: out() });
    const m = await sharp(edge.results[0].output_path).metadata();
    expect([m.width, m.height]).toEqual([400, 600]);
    await expect(call('image_resize_batch', { paths: [photo], output_dir: out() })).rejects.toThrow(/바꿀 크기/);
  }, 60_000);
});

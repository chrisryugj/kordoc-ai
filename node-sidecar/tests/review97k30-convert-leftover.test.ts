/** 97차 k30: 변환(convert)은 결과 이름을 빈 파일로 잡은 뒤(claim) 그림 폴더를 잡고 글을 만들어 쓴다.
 *  이름을 잡은 뒤 쓰기 전에 실패하면(그림 폴더를 만들 수 없음: 결과 폴더에 `images` 라는 파일이 있거나 `images` 폴더가 읽기 전용)
 *  0바이트 결과 파일이 남았다. 화면은 실패로 알리는데 폴더에는 빈 "사진첩.md" 가 생겨 있다. 일괄 변환도 같다.
 *  → 이름을 잡은 뒤의 어떤 실패에도 잡아 둔 결과 파일과 그림 폴더를 지운다. 읽다 실패하는 문서(손상·멈춤)는 이름을 잡기 전이라 남는 것이 없다(확인) */
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn(), sendToken: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let album: string;
let n = 0;
/** 새 결과 폴더 */
const outDir = () => { const d = join(env.work, `결과${++n}`); mkdirSync(d, { recursive: true }); return d; };

beforeAll(async () => {
  env = setupEnv();
  const pic = join(env.work, 'p.png');
  writeFileSync(pic, await sharp({ create: { width: 40, height: 30, channels: 3, background: '#f00' } }).png().toBuffer());
  album = (await call<{ output_path: string }>('images_to_hwpx', { paths: [pic], output_path: join(env.work, '사진첩.hwpx') })).output_path;
}, 120_000);

describe('97차 k30: 변환이 실패하면 잡아 둔 결과를 남기지 않는다', () => {
  it('되는 변환은 글과 그림 폴더를 만든다 (기준)', async () => {
    const out = outDir();
    await call('convert', { path: album, format: 'md', save: true, images: true, output_dir: out });
    expect(readdirSync(out).sort()).toEqual(['images', '사진첩.md']);
    expect(readdirSync(join(out, 'images', '사진첩')).length).toBeGreaterThan(0);
  }, 60_000);

  it('결과 폴더에 images 라는 파일이 있어 그림 폴더를 못 만들면 0바이트 결과를 남기지 않는다', async () => {
    const out = outDir();
    writeFileSync(join(out, 'images'), '사용자의 파일');
    await expect(call('convert', { path: album, format: 'md', save: true, images: true, output_dir: out })).rejects.toThrow();
    // 종전: ['images', '사진첩.md'] (사진첩.md 는 0바이트)
    expect(readdirSync(out)).toEqual(['images']);
  }, 60_000);

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('images 폴더가 읽기 전용이어도 남기지 않는다', async () => {
    const out = outDir();
    mkdirSync(join(out, 'images'));
    chmodSync(join(out, 'images'), 0o555);
    try {
      await expect(call('convert', { path: album, format: 'html', save: true, images: true, output_dir: out })).rejects.toThrow();
      expect(readdirSync(out)).toEqual(['images']);
      expect(readdirSync(join(out, 'images'))).toEqual([]);
    } finally {
      chmodSync(join(out, 'images'), 0o755);
    }
  }, 60_000);

  it('일괄 변환도 그 파일만 실패로 적고 남기지 않는다', async () => {
    const out = outDir();
    writeFileSync(join(out, 'images'), '사용자의 파일');
    const r = await call<{ results: Array<{ ok: boolean; error?: string }> }>('convert_batch', { paths: [album], format: 'md', images: true, output_dir: out });
    expect(r.results[0].ok).toBe(false);
    expect(readdirSync(out)).toEqual(['images']);
  }, 60_000);

  it('읽다 실패하는 문서(손상)와 멈춘 변환은 아무것도 남기지 않는다', async () => {
    const out = outDir();
    const broken = join(env.work, '손상.hwpx');
    writeFileSync(broken, Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(200, 7)]));
    await expect(call('convert', { path: broken, format: 'md', save: true, output_dir: out })).rejects.toThrow();
    expect(readdirSync(out)).toEqual([]);
    const { convert } = await import('../src/core/converter/index.js');
    const ac = new AbortController();
    ac.abort();
    await expect(convert({ path: album, format: 'md', save: true, images: true, output_dir: out }, ac.signal)).rejects.toThrow();
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);
});

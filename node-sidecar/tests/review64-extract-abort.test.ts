/** 64차 리뷰 L-extract_images: 그림 꺼내기가 멈추기를 보지 않고 끝까지 썼고, 멈추거나 쓰다 실패해도 만든 파일·폴더를 남겼다 */

import { describe, it, expect, vi } from 'vitest';
import { existsSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { tempDir } from './tmp-dirs.js';

const w = vi.hoisted(() => ({ armed: null as null | (() => void), writes: 0 }));
// 꺼낸 그림을 하나 쓰고 나면 멈춘다
vi.mock('node:fs/promises', async (orig) => {
  const m = await orig<typeof import('node:fs/promises')>();
  return {
    ...m,
    writeFile: async (...a: Parameters<typeof m.writeFile>) => {
      await m.writeFile(...a);
      if (w.armed) { w.writes++; w.armed(); }
    },
  };
});

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r64-ext-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { extractImages } = await import('../src/core/extract/index.js');
const { imagesToHwpx } = await import('../src/core/images/index.js');

const dir = tempDir('kordoc-ai-r64-ext-');

describe('L-extract_images: 멈추기와 정리', () => {
  it('멈추면 그만 쓰고 이번에 쓴 그림·만든 폴더를 지운다 (사용자가 고른 폴더는 남긴다)', async () => {
    const pics: string[] = [];
    for (const [i, c] of ['#f00', '#0f0', '#00f'].entries()) {
      const p = join(dir, `p${i}.png`);
      writeFileSync(p, await sharp({ create: { width: 40, height: 30, channels: 3, background: c } }).png().toBuffer());
      pics.push(p);
    }
    const doc = (await imagesToHwpx({ paths: pics, output_dir: dir }, new AbortController().signal)).output_path;

    // 1) 기본 폴더(엔진이 만든 폴더)
    const out = join(dir, 'made', '그림');
    let ac = new AbortController();
    w.armed = () => ac.abort();
    const e1 = await extractImages({ path: doc, output_dir: out }, ac.signal).then(() => null, (e: unknown) => e);
    w.armed = null;
    expect((e1 as Error)?.name).toBe('AbortError');
    expect(existsSync(out)).toBe(false);

    // 2) 미리 있던 폴더: 쓴 그림만 지우고 폴더는 둔다
    const mine = join(dir, '내 폴더');
    mkdirSync(mine);
    ac = new AbortController();
    w.armed = () => ac.abort();
    const e2 = await extractImages({ path: doc, output_dir: mine }, ac.signal).then(() => null, (e: unknown) => e);
    w.armed = null;
    expect((e2 as Error)?.name).toBe('AbortError');
    expect(existsSync(mine)).toBe(true);
    expect(readdirSync(mine)).toEqual([]);

    // 3) 멈추지 않으면 셋 다
    const ok = await extractImages({ path: doc, output_dir: join(dir, 'ok') }, new AbortController().signal);
    expect(ok.count).toBe(3);
    expect(readdirSync(ok.output_dir).length).toBe(3);
  }, 30_000);
});

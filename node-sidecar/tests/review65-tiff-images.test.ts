/** 65차: 여러 장짜리 TIFF(스캐너·팩스)를 한글 문서로 바꾸거나 줄이면 첫 장만 남기고 성공으로 알렸다 */

import { readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { parse } from 'kordoc';
import sharp from 'sharp';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r65-tiff-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { imageResizeBatch, imagesToHwpx, MAX_HWPX_IMAGES } = await import('../src/core/images/index.js');

const dir = tempDir('kordoc-ai-r65-tiff-');
const sig = () => new AbortController().signal;

async function tiff(name: string, colors: string[], w = 80, h = 110): Promise<string> {
  const pages = await Promise.all(colors.map((background) => sharp({ create: { width: w, height: h, channels: 3, background } }).png().toBuffer()));
  const path = join(dir, name);
  writeFileSync(path, await (pages.length > 1 ? sharp(pages, { join: { animated: true } }) : sharp(pages[0])).tiff({ compression: 'lzw' }).toBuffer());
  return path;
}

describe('여러 장짜리 TIFF', () => {
  it('한글 문서에는 장마다 한 장씩, 몇째 장인지 적어 넣는다', async () => {
    const fax = await tiff('팩스.tif', ['#ff0000', '#00ff00', '#0000ff']);
    const one = await tiff('한 장.tif', ['#888888']);
    const r = await imagesToHwpx({ paths: [fax, one], output_dir: join(dir, 'out') }, sig());
    expect(r).toMatchObject({ count: 4, failed: [] });
    // 파일 이름의 "외 n건" 은 파일 수
    expect(r.output_path).toMatch(/팩스_외1건_그림\.hwpx$/);
    const zip = await JSZip.loadAsync(readFileSync(r.output_path));
    const bins = Object.keys(zip.files).filter((n) => /^BinData\/./.test(n)).sort();
    expect(bins).toHaveLength(4);
    const color = async (n: string) => (await sharp(await zip.file(n)!.async('nodebuffer')).stats()).channels.map((c) => Math.round(c.mean / 255));
    expect(await Promise.all(bins.slice(0, 3).map(color))).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    const md = await parse(readFileSync(r.output_path));
    expect(md.success && md.markdown).toMatch(/팩스 \(1\/3장\)[\s\S]*팩스 \(3\/3장\)[\s\S]*한 장/);
  }, 60_000);

  it('상한은 파일 수가 아니라 장 수로 센다', async () => {
    const long = await tiff('긴 팩스.tif', Array(MAX_HWPX_IMAGES).fill('#ffffff'), 8, 8);
    const one = await tiff('한 장 더.tif', ['#888888']);
    const out = join(dir, 'over');
    await expect(imagesToHwpx({ paths: [long, one], output_dir: out }, sig())).rejects.toThrow(/50장까지.*51장/);
    expect(existsSync(out) ? readdirSync(out) : []).toEqual([]);
    // 한 파일이 혼자 넘으면 "그림을 나눠 만드세요" 는 할 수 없는 일이다
    const longer = await tiff('더 긴 팩스.tif', Array(MAX_HWPX_IMAGES + 1).fill('#ffffff'), 8, 8);
    await expect(imagesToHwpx({ paths: [longer], output_dir: out }, sig())).rejects.toThrow(/더 긴 팩스\.tif.*51장.*PDF로 저장/);
  }, 60_000);

  it('줄이기·크기 바꾸기는 첫 장만 만들지 않고 할 일을 알린다', async () => {
    const fax = await tiff('줄일 팩스.tif', ['#ff0000', '#00ff00', '#0000ff']);
    const one = await tiff('줄일 한 장.tif', ['#888888']);
    const out = join(dir, 'small');
    for (const how of [{ shrink: true }, { max_edge: 50 }]) {
      const [a, b] = (await imageResizeBatch({ paths: [fax, one], output_dir: out, ...how }, sig())).results;
      expect(a).toMatchObject({ ok: false, error: expect.stringMatching(/3장.*PDF로 저장/) });
      expect(a.output_path).toBeUndefined();
      expect(b.ok).toBe(true);
    }
    expect(readdirSync(out).filter((f) => f.startsWith('줄일 팩스'))).toEqual([]);
  }, 60_000);
});

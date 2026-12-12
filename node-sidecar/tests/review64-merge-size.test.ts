/** 64차 리뷰 M4: 한글 합치기(merge_files native)에 크기 상한이 없고 같은 그림을 문서마다 따로 실었다.
 *  로고가 든 1.42MB 문서 200개 → 합본 284MB·엔진 RSS 1.6GB */

import { describe, it, expect } from 'vitest';
import { truncateSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import sharp from 'sharp';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r64-msize-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { mergeFiles } = await import('../src/core/merge/index.js');
const { imagesToHwpx } = await import('../src/core/images/index.js');
const { MAX_MERGE_BYTES } = await import('../src/core/merge/index.js');
const { errorText } = await import('../src/core/errors.js');

const dir = tempDir('kordoc-ai-r64-msize-');
const ac = () => new AbortController().signal;

describe('M4: 한글 합치기 크기', () => {
  it('같은 그림은 합본에 한 번만 싣고 모든 구역이 그 그림을 가리킨다', async () => {
    // 잡음 그림이라 압축으로 줄지 않는다
    const w = 300, h = 300;
    const raw = Buffer.alloc(w * h * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 7919) % 251;
    const jpg = join(dir, 'logo.jpg');
    writeFileSync(jpg, await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toBuffer());
    const one = await imagesToHwpx({ paths: [jpg], output_dir: dir }, ac());
    const files: string[] = [];
    for (let i = 0; i < 5; i++) { const f = join(dir, `문서_${i + 1}.hwpx`); copyFileSync(one.output_path, f); files.push(f); }
    const r = await mergeFiles({ files, output_path: join(dir, '합본.hwpx'), mode: 'native' }, ac());
    expect(r.file_count).toBe(5);
    const zip = await JSZip.loadAsync(await import('node:fs').then((fs) => fs.readFileSync(r.output_path)));
    const bins = Object.keys(zip.files).filter((n) => /^BinData\//.test(n) && !zip.files[n].dir);
    expect(bins.length).toBe(1);
    const hpf = await zip.file('Contents/content.hpf')!.async('string');
    const ids = new Set([...hpf.matchAll(/<opf:item\s[^>]*\bid="([^"]*)"[^>]*href="BinData\/[^"]*"/g)].map((m) => m[1]));
    expect(ids.size).toBe(1);
    const refs: string[] = [];
    for (const n of Object.keys(zip.files).filter((x) => /section\d+\.xml$/.test(x))) {
      for (const m of (await zip.file(n)!.async('string')).matchAll(/binaryItemIDRef="([^"]*)"/g)) refs.push(m[1]);
    }
    expect(refs.length).toBe(5);
    for (const ref of refs) expect(ids.has(ref)).toBe(true);
  });

  it('넣는 파일 합이 상한을 넘으면 읽기 전에 한국어로 거절하고 결과를 쓰지 않는다', async () => {
    expect(MAX_MERGE_BYTES).toBeGreaterThan(0);
    const a = join(dir, '큰1.hwpx');
    const b = join(dir, '큰2.hwpx');
    // 빈 자리만 잡은 파일(디스크·메모리를 쓰지 않는다)
    writeFileSync(a, ''); truncateSync(a, Math.ceil(MAX_MERGE_BYTES / 2) + 1024);
    writeFileSync(b, ''); truncateSync(b, Math.ceil(MAX_MERGE_BYTES / 2) + 1024);
    const out = join(dir, '큰합본.hwpx');
    const msg = await mergeFiles({ files: [a, b], output_path: out, mode: 'native' }, ac()).then(() => 'OK', (e: unknown) => errorText(e));
    expect(msg).toMatch(/MB.*나눠/);
    expect(existsSync(out)).toBe(false);
  });
});

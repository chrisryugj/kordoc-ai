/** 64차 리뷰 L-결과 파일 제자리 쓰기: 결과 파일을 최종 이름에 바로 써서(writeFile) 쓰다 실패하면(디스크 참·공유 폴더 끊김) 반쪽 파일이
 *  결과 이름으로 남았다. 옆에 다 쓴 뒤 바꿔 넣는다(atomicWriteFile). 대표 몇 곳: 합치기(글·PDF), 쪽 뽑기, 쪽을 그림으로 */

import { describe, it, expect, vi } from 'vitest';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { tempDir } from './tmp-dirs.js';

const w = vi.hoisted(() => ({ fail: false }));
// 디스크가 찬 것처럼: 반만 쓰고 ENOSPC
vi.mock('node:fs/promises', async (orig) => {
  const m = await orig<typeof import('node:fs/promises')>();
  return {
    ...m,
    writeFile: async (...a: Parameters<typeof m.writeFile>) => {
      if (!w.fail) return m.writeFile(...a);
      const [path, data] = a;
      const buf = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data as Uint8Array);
      await m.writeFile(path, buf.subarray(0, Math.floor(buf.length / 2)));
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    },
  };
});

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r64-atomic-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { mergeFiles, extractPdfPages } = await import('../src/core/merge/index.js');
const { pdfToImages } = await import('../src/core/pdf-pages/index.js');

const dir = tempDir('kordoc-ai-r64-atomic-');
const ac = () => new AbortController().signal;
const leftovers = (d: string) => readdirSync(d).filter((n) => n.endsWith('.tmp'));

async function failing<T>(run: () => Promise<T>): Promise<unknown> {
  w.fail = true;
  try {
    return await run().then(() => null, (e: unknown) => e);
  } finally {
    w.fail = false;
  }
}

describe('L-결과 파일: 쓰다 실패하면 반쪽 결과를 남기지 않는다', () => {
  it('합치기(글·PDF)·쪽 뽑기·쪽을 그림으로', async () => {
    const a = join(dir, 'a.md'); const b = join(dir, 'b.md');
    writeFileSync(a, '# 가\n\n본문 가'.repeat(200)); writeFileSync(b, '# 나\n\n본문 나'.repeat(200));
    const d = await PDFDocument.create();
    d.addPage([100, 100]); d.addPage([100, 100]);
    const p1 = join(dir, 'p1.pdf'); const p2 = join(dir, 'p2.pdf');
    writeFileSync(p1, await d.save()); writeFileSync(p2, await d.save());

    const out = dir;
    const md = join(out, '합본.md');
    expect((await failing(() => mergeFiles({ files: [a, b], output_path: md }, ac())) as { code?: string })?.code).toBe('ENOSPC');
    expect(existsSync(md)).toBe(false);

    const pdf = join(out, '합본.pdf');
    expect((await failing(() => mergeFiles({ files: [p1, p2], output_path: pdf, mode: 'native' }, ac())) as { code?: string })?.code).toBe('ENOSPC');
    expect(existsSync(pdf)).toBe(false);

    const one = join(out, '뽑기.pdf');
    expect((await failing(() => extractPdfPages({ file: p1, output_path: one, pages: '1' }, ac())) as { code?: string })?.code).toBe('ENOSPC');
    expect(existsSync(one)).toBe(false);
    expect(leftovers(out)).toEqual([]);

    const imgs = join(dir, '그림들');
    expect((await failing(() => pdfToImages({ path: p1, dpi: 72, output_dir: imgs })) as { code?: string })?.code).toBe('ENOSPC');
    expect(existsSync(imgs) ? readdirSync(imgs, { recursive: true }) : []).toEqual([]);
  }, 30_000);
});

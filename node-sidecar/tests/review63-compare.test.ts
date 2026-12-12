import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { markdownToHwpx } from 'kordoc';
import { compareDocs, compareHwpx } from '../src/core/comparator/index.js';
import { compareVisual } from '../src/core/comparator/visual.js';
import { makePng, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn() }));

describe('63차 비교: 표 칸 안 그림', () => {
  it('표 칸 사진만 바꾸면 "변경"으로 짚고 대조표도 만든다', async () => {
    const { work } = setupEnv();
    const md = '# 현장 사진 대지\n\n| 구분 | 사진 |\n| --- | --- |\n| 공사 전 | ![사진](photo.png) |\n| 비고 | 확인 |\n';
    const file = async (name: string, png: Buffer) => {
      const path = join(work, name + '.hwpx');
      writeFileSync(path, Buffer.from(await markdownToHwpx(md, { images: { 'photo.png': png } })));
      return path;
    };
    const p = { old_path: await file('old', await makePng(80, 40, 'A')), new_path: await file('new', await makePng(80, 40, 'B')) };
    const r = await compareDocs(p);
    expect(r.stats.modified).toBe(1);
    const row = r.rows.find((x) => x.type === 'modified')!;
    expect(row.new).toContain('[그림 바뀜]');
    expect(row.old).not.toBe(row.new);
    const v = await compareVisual(p);
    expect(v.stats.modified).toBe(1);
    await expect(compareHwpx(p)).resolves.toMatchObject({ stats: { modified: 1 } });
    // 같은 사진이면 그대로 같음
    const same = await compareDocs({ old_path: p.old_path, new_path: p.old_path });
    expect(same.stats.modified).toBe(0);
  });
});

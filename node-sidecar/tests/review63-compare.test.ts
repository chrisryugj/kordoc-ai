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

describe('63차 나란히 보기: 낱말만 넣은 바뀜·빈 문서', () => {
  const paras = (f: (i: number) => string) => Array.from({ length: 10 }, (_, i) => f(i + 1)).join('\n\n');
  const base = (i: number) => `${i}. 가온시 ${i}번 항목은 담당 부서가 매월 점검하고 결과를 보고한다.`;
  const file = async (work: string, name: string, md: string) => {
    const path = join(work, name + '.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
    return path;
  };

  it('문단에 낱말만 넣으면 원본 쪽에도 들어갈 자리와 쪽이 잡힌다', async () => {
    const { work } = setupEnv();
    const p = {
      old_path: await file(work, 'ins-old', paras(base)),
      new_path: await file(work, 'ins-new', paras((i) => (i === 6 ? base(i).replace('매월 점검하고', '매월 현장을 점검하고') : base(i)))),
    };
    const v = await compareVisual(p);
    expect(v.changes).toHaveLength(1);
    expect(v.changes[0]).toMatchObject({ old_page: 1, new_page: 1 });
    const gap = v.old!.marks.find((m) => m.change === v.changes[0].id)!;
    expect(gap.kind).toBe('gap');
    // 넣은 자리는 6번 문단 줄 (새 쪽 상자와 같은 높이)
    const add = v.new!.marks.find((m) => m.change === v.changes[0].id)!;
    expect(Math.abs(gap.y - add.y)).toBeLessThan(0.02);
    // 반대로 낱말만 뺀 바뀜은 새 쪽에 자리
    const back = await compareVisual({ old_path: p.new_path, new_path: p.old_path });
    expect(back.changes[0]).toMatchObject({ old_page: 1, new_page: 1 });
  });

  it('빈 한글 문서와 견주면 "스캔한 PDF" 안내 대신 빈 쪽을 그대로 놓는다', async () => {
    const { work } = setupEnv();
    const v = await compareVisual({ old_path: await file(work, 'empty', ' '), new_path: await file(work, 'full', paras(base)) });
    expect(v.old_why).toBeUndefined();
    expect(v.old?.pages.length).toBe(1);
    expect(v.old?.marks).toEqual([]);
    expect(v.new?.marks.length).toBeGreaterThan(0);
  });
});

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { markdownToHwpx, parse, type IRBlock } from 'kordoc';
import { compareDocs, compareHwpx, compareRows, diffBlockLists, settleDiff, wordDiff } from '../src/core/comparator/index.js';
import { compareVisual } from '../src/core/comparator/visual.js';
import { buildXlsx } from '../src/core/excel/xlsx.js';
import { setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn() }));

describe('비교에서 표시용 글이 같아도 달라진 내용', () => {
  it('대상에서 제외로 옮긴 청소년을 비교 목록과 저장본에도 표시한다', async () => {
    const { work } = setupEnv();
    const file = async (name: string, row: string) => {
      const path = join(work, name + '.hwpx');
      writeFileSync(path, Buffer.from(await markdownToHwpx('| 대상 | 제외 |\n| --- | --- |\n' + row)));
      return path;
    };
    const p = { old_path: await file('a', '| 성인 · 청소년 | 아동 |'), new_path: await file('b', '| 성인 | 청소년 · 아동 |') };
    const d = await compareVisual(p);
    expect(d.stats.modified).toBe(1);
    expect(d.changes[0].old).not.toBe(d.changes[0].new);
    expect(d.rows[0].old).not.toBe(d.rows[0].new);
    for (const divider of ['│', '\u0001']) {
      const marks = wordDiff('성인 · 청소년 ' + divider + ' 아동', '성인 ' + divider + ' 청소년 · 아동');
      for (const side of [marks.old, marks.new]) {
        expect(side.filter((s) => s.changed).map((s) => s.text).join('')).toContain('청소년');
      }
    }
    const r = await compareHwpx(p);
    const saved = await parse(readFileSync(r.output_path));
    expect(saved.success && saved.markdown).toContain('청소년');
  });

  it('링크 주소만 바뀌어도 링크 글자가 있는 쪽에 표시한다', async () => {
    const { work } = setupEnv();
    const file = async (name: string) => {
      const path = join(work, name + '.hwpx');
      writeFileSync(path, Buffer.from(await markdownToHwpx('[신청서](https://example.org/' + name + ')')));
      return path;
    };
    const p = { old_path: await file('old'), new_path: await file('new') };
    const d = await compareVisual(p);
    expect(d.changes[0]).toMatchObject({ old_page: 1, new_page: 1 });
    const { output_path } = await compareDocs({ ...p, export: 'html' });
    const html = readFileSync(output_path!, 'utf8');
    expect(html).toContain('https://example.org/old');
    expect(html).toContain('https://example.org/new');
  });

  it.each([
    ['[신청서](https://example.org/old)', '[신청서](https://example.org/new)', '/old'],
    ['10<sup>4</sup>원', '104원', '4'],
    ['H<sub>2</sub>O', 'H2O', '2'],
  ])('링크 목적지와 첨자: %s', (a, b, expected) => {
    const para = (text: string): IRBlock => ({ type: 'paragraph', text });
    const r = settleDiff(diffBlockLists([para(a)], [para(b)]));
    expect(r.stats.unchanged).toBe(0);
    const rows = compareRows(r.diffs);
    expect(rows[0].old).not.toBe(rows[0].new);
    expect(rows.some((x) => x.old.includes(expected))).toBe(true);
  });

  it('표 병합 범위와 칸 속 링크 주소를 구분한다', () => {
    const table = (colSpan: number, url: string): IRBlock => ({ type: 'table', table: { rows: 1, cols: 2, hasHeader: false,
      cells: [[{ text: '[안내](https://example.org/' + url + ')', rowSpan: 1, colSpan }, { text: '', rowSpan: 1, colSpan: 1 }]] } });
    for (const b of [table(2, 'old'), table(1, 'new')]) {
      const d = settleDiff(diffBlockLists([table(1, 'old')], [b]));
      expect(d.stats.modified).toBe(1);
      const row = compareRows(d.diffs)[0];
      expect(row.old).not.toBe(row.new);
    }
  });

  it('앞 100개 시트만 읽었으면 전체 일치 판정과 대조표 저장 모두 중단한다', async () => {
    const { work } = setupEnv();
    const a = join(work, 'all.xlsx'), b = join(work, 'tail.xlsx');
    const pages = Array.from({ length: 101 }, (_, i) => ({ name: '목록' + i, rows: [['구분'], ['항목' + i]] }));
    writeFileSync(a, await buildXlsx(pages.slice(0, 100)));
    writeFileSync(b, await buildXlsx(pages));
    const p = { old_path: a, new_path: b };
    await expect(compareDocs({ ...p, export: 'html' })).rejects.toThrow(/새 문서.*100개/);
    await expect(compareVisual(p)).rejects.toThrow(/새 문서.*100개/);
    await expect(compareHwpx(p)).rejects.toThrow(/새 문서.*100개/);
  });
});

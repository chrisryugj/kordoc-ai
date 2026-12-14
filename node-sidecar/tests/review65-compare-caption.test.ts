/** 65차: 표 캡션(표 제목·단위 줄)만 바뀐 문서를 "두 문서 내용이 같습니다"로 냈다 → 캡션은 표 앞뒤의 문단으로 풀어 견준다 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { markdownToHwpx, parse, type IRBlock } from 'kordoc';
import { compareDocs, compareHwpx, compareRows, diffBlockLists, liftCaptions, settleDiff } from '../src/core/comparator/index.js';
import { alignText, compareVisual } from '../src/core/comparator/visual.js';
import { setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn() }));

let work: string;
beforeAll(() => { work = setupEnv().work; });

const MD = '# 사업비 내역\n\n본문입니다.\n\n| 항목 | 금액 |\n| --- | --- |\n| 인건비 | 1,200 |\n| 운영비 | 300 |\n\n끝 문단입니다.\n';

/** 첫 표에 한글 캡션(hp:caption)을 단 HWPX */
async function withCaption(name: string, caption: string, side: 'TOP' | 'BOTTOM' = 'TOP', md = MD): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md));
  const entry = 'Contents/section0.xml';
  const xml = await zip.file(entry)!.async('string');
  const cap = `<hp:caption side="${side}" fullSz="0" width="8504" gap="850" lastWidth="30000"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${caption}</hp:t></hp:run></hp:p></hp:subList></hp:caption>`;
  const out = xml.replace(/(<hp:tbl\b[\s\S]*?<hp:outMargin\b[^>]*\/>)/, `$1${cap}`);
  if (out === xml) throw new Error('표를 찾지 못했습니다');
  zip.file(entry, out);
  const path = join(work, name);
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));
  return path;
}

describe('표 캡션만 바뀐 문서', () => {
  it.each(['TOP', 'BOTTOM'] as const)('단위를 고친 캡션(%s)이 대조표·나란히 보기·대비표에 나온다', async (side) => {
    const p = {
      old_path: await withCaption(`옛-${side}.hwpx`, '표 1. 2026년 사업비 (단위: 천원)', side),
      new_path: await withCaption(`새-${side}.hwpx`, '표 1. 2026년 사업비 (단위: 백만원)', side),
    };
    const d = await compareDocs(p);
    expect(d.stats).toMatchObject({ added: 0, removed: 0, modified: 1 });
    const row = d.rows.find((r) => r.type === 'modified')!;
    expect(row.old).toContain('(단위: 천원)');
    expect(row.new).toContain('(단위: 백만원)');

    const v = await compareVisual(p);
    expect(v.changes).toHaveLength(1);
    expect(v.changes[0]).toMatchObject({ old_page: 1, new_page: 1 });
    // 바뀐 낱말만 칠한다 (표 전체가 아니라)
    expect(v.new!.marks).toHaveLength(1);

    const saved = await parse(readFileSync((await compareHwpx(p)).output_path));
    expect(saved.success && saved.markdown).toContain('백만원');
  });

  it('캡션을 새로 단 표, 캡션이 같은 표', async () => {
    const plain = join(work, '캡션 없음.hwpx');
    writeFileSync(plain, Buffer.from(await markdownToHwpx(MD)));
    const cap = await withCaption('캡션.hwpx', '(단위: 천원)');
    const d = await compareDocs({ old_path: plain, new_path: cap });
    expect(d.stats).toMatchObject({ added: 1, removed: 0, modified: 0 });
    expect(d.rows.find((r) => r.type === 'added')!.new).toBe('(단위: 천원)');
    expect((await compareDocs({ old_path: cap, new_path: cap })).stats).toMatchObject({ added: 0, removed: 0, modified: 0 });
  });

  it('한쪽은 캡션, 한쪽은 표 앞 문단으로 읽힌 같은 글(PDF ↔ 한글)은 같음', () => {
    const cells = [[{ text: '가', colSpan: 1, rowSpan: 1 }, { text: '나', colSpan: 1, rowSpan: 1 }]];
    const table = (caption?: string): IRBlock => ({ type: 'table', table: { rows: 1, cols: 2, cells, hasHeader: false, ...(caption ? { caption } : {}) } });
    const para: IRBlock = { type: 'paragraph', text: '표 1. 부서별 예산' };
    const r = settleDiff(diffBlockLists(liftCaptions([para, table()]), liftCaptions([table('표 1. 부서별 예산')])));
    expect(r.stats).toEqual({ added: 0, removed: 0, modified: 0, unchanged: 2 });
    expect(compareRows(r.diffs)).toEqual([]);
  });

  it('여러 문단 캡션은 HWP(빈칸으로 이음)와 HWPX(줄바꿈으로 이음)가 같다', () => {
    const table = (caption: string): IRBlock => ({ type: 'table', table: { rows: 1, cols: 1, cells: [[{ text: '가', colSpan: 1, rowSpan: 1 }]], hasHeader: false, caption } });
    const r = settleDiff(diffBlockLists(liftCaptions([table('※ 첫 줄 ※ 둘째 줄')]), liftCaptions([table('※ 첫 줄\n※ 둘째 줄')])));
    expect(r.stats).toEqual({ added: 0, removed: 0, modified: 0, unchanged: 2 });
  });

  it('칸 안 표의 캡션도 쪽 글에 맞출 글에 든다', () => {
    const inner: IRBlock = { type: 'table', table: { rows: 1, cols: 1, cells: [[{ text: '값', colSpan: 1, rowSpan: 1 }]], hasHeader: false, caption: '(단위: 천원)' } };
    const outer: IRBlock = { type: 'table', table: { rows: 1, cols: 1, cells: [[{ text: '(단위: 천원)\n값', colSpan: 1, rowSpan: 1, blocks: [inner] }]], hasHeader: false } };
    expect(alignText(outer)).toContain('(단위: 천원)');
  });
});

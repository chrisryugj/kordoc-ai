/** 58차 리뷰: 편집기 AI 문서 연산 (studio-plugin/kordoc-ai-ops.mjs) — 실제 rhwp 엔진에서 고치고 HWP·HWPX 로 저장해 다시 읽는다 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import * as ops from '../studio-plugin/kordoc-ai-ops.mjs';

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});

function blank(lines: string[]) {
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  lines.forEach((t, i) => {
    if (i > 0) doc.splitParagraph(0, i - 1, doc.getParagraphLength(0, i - 1));
    doc.insertText(0, i, 0, t);
  });
  return doc;
}
const paraText = (doc: HwpDocument, p: number) => { const n = doc.getParagraphLength(0, p); return n ? doc.getTextRange(0, p, 0, n) : ''; };
const reopen = (doc: HwpDocument, fmt: 'hwp' | 'hwpx') => new HwpDocument(fmt === 'hwp' ? doc.exportHwp() : doc.exportHwpx());
const rejects = (fn: () => unknown, re: RegExp) => expect(fn).toThrow(re);

describe('L2: 음수 범위', () => {
  it('개요 from 이 음수면 거절, null 은 처음부터', () => {
    const doc = blank(['하나', '둘']);
    rejects(() => ops.outline(doc, { from: -50 }), /from 은 0 이상/);
    rejects(() => ops.outline(doc, { from: 1.5 }), /from 은 0 이상/);
    expect(ops.outline(doc, { from: null }).blocks[0].id).toBe('0.0');
  });

  it('표 읽기 from_row 음수·row_count 0 이하는 거절', () => {
    const doc = blank(['하나']);
    const t = ops.insertTable(doc, { after: '0.0', rows: [['a'], ['b'], ['c']] }).table;
    rejects(() => ops.readTable(doc, { table: t, from_row: -1 }), /from_row 는 0 이상/);
    rejects(() => ops.readTable(doc, { table: t, from_row: 1, row_count: -3 }), /row_count 는 1 이상/);
    rejects(() => ops.readTable(doc, { table: t, row_count: 0 }), /row_count 는 1 이상/);
    expect(ops.readTable(doc, { table: t, from_row: 1, row_count: 1 }).cells).toEqual([['b']]);
    expect(ops.readTable(doc, { table: t, from_row: null, row_count: null }).cells).toHaveLength(3);
  });
});

describe('L5: 표 넣기 줄 수 확인', () => {
  it('줄이 아주 많아도 상한 안내로 거절한다 (호출 스택 넘침 대신)', () => {
    const doc = blank(['하나']);
    rejects(() => ops.insertTable(doc, { after: '0.0', rows: Array.from({ length: 300_000 }, () => ['a']) }), /200줄까지/);
    rejects(() => ops.insertTable(doc, { after: '0.0', rows: [Array.from({ length: 21 }, () => 'a')] }), /1~20열/);
    expect(ops.outline(doc).total).toBe(1);
  });
});

describe('L1: 쓰기 인자의 제어 글자', () => {
  it.each(['hwp', 'hwpx'] as const)('탭 밖의 제어 글자는 빼고 넣는다 (%s 로 저장해 다시 읽어도 뒤 글이 남는다)', (fmt) => {
    const doc = blank(['하나', '둘', '셋', '넷']);
    ops.setParagraph(doc, { id: '0.0', text: 'A\u000bB' });
    ops.setParagraph(doc, { id: '0.1', text: 'C\u0002D\u0000E\u001fF' });
    ops.replace(doc, { find: '셋', replace: 'G\u000cH' });
    ops.insertParagraphs(doc, { after: '0.3', texts: ['I\u0007J'] });
    const back = reopen(doc, fmt);
    expect([0, 1, 2, 4].map((p) => paraText(back, p))).toEqual(['AB', 'CDEF', 'GH', 'IJ']);
  });

  it('\\r·\\r\\n 은 줄바꿈으로 본다: 문단 하나 쓰기는 거절, 칸 채우기는 칸 안 문단으로', () => {
    const doc = blank(['하나', '둘']);
    rejects(() => ops.setParagraph(doc, { id: '0.0', text: 'E\rF' }), /줄바꿈/);
    rejects(() => ops.replace(doc, { find: '둘', replace: '가\r\n나' }), /줄바꿈/);
    rejects(() => ops.insertParagraphs(doc, { after: '0.1', texts: ['가\r나'] }), /줄바꿈/);
    expect(paraText(doc, 0)).toBe('하나');
    const t = ops.insertTable(doc, { after: '0.1', rows: [['머리'], ['가\r\n나\u0001다']] }).table;
    expect(ops.readTable(doc, { table: t }).cells[1][0]).toBe('가\n나다');
    ops.fillCells(doc, { table: t, cells: [{ row: 1, col: 0, text: '라\r마' }] });
    expect(ops.readTable(doc, { table: t }).cells[1][0]).toBe('라\n마');
  });

  it('스타일·글꼴 이름은 50자까지, 제어 글자는 빼고', () => {
    const doc = blank(['본문']);
    rejects(() => ops.createStyle(doc, { name: '가'.repeat(51) }), /스타일 이름은 50자까지/);
    rejects(() => ops.editStyle(doc, { name: ops.styles(doc)[0].name, new_name: '나'.repeat(51) }), /스타일 이름은 50자까지/);
    rejects(() => ops.formatText(doc, { id: '0.0', font: '다'.repeat(51) }), /글꼴 이름은 50자까지/);
    expect(ops.createStyle(doc, { name: '보고\u0001서' }).name).toBe('보고서');
    expect(ops.styles(doc).some((s: { name: string }) => s.name === '보고서')).toBe(true);
  });
});

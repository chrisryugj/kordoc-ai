/** 45차 리뷰: 편집기 AI 문서 연산
 *  칸 목록(그려진 칸 상자 대신 칸 정보) · 묶음 모드 · 칸 채우기 줄마다 글자 모양 · 인자 형(숫자 문단 자리·빠진 text·글 행 번호) ·
 *  거절 까닭 · 누름틀로 끝나는 줄 뒤 넣기 · 쪽 나눔 잇지 않기 · 긴 표 줄 범위 · 칸 안 표 앞뒤 글 · 되풀이 바꾸기 알림 ·
 *  플러그인이 센 되돌리기 단계 · 문맥 줄이기 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import * as ops from '../studio-plugin/kordoc-ai-ops.mjs';
import { aiPlugin } from '../studio-plugin/kordoc-ai-plugin.mjs';
import { checkArgs, fitMessages, toMessages } from '../src/core/ai/agent-step.js';
import { TOOLS } from '../../src/lib/hwp-agent/tools.js';
import { budget } from './cpu-time.js';

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});

function blank(lines: string[]) {
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  doc.beginBatch();
  lines.forEach((t, i) => { if (i > 0) doc.splitParagraph(0, i - 1, doc.getParagraphLength(0, i - 1)); doc.insertText(0, i, 0, t); });
  doc.endBatch();
  return doc;
}
const texts = (doc: HwpDocument) => Array.from({ length: doc.getParagraphCount(0) }, (_, i) => doc.getTextRange(0, i, 0, doc.getParagraphLength(0, i)));
const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

describe('45차: 표 칸', () => {
  it('안에 표가 든 1×1 상자 표를 읽고 채운다 (칸 상자에 안쪽 표 칸이 섞여 "셀 인덱스 1 범위 초과" 로 실패)', () => {
    const d = blank(['앞']);
    const box = ops.insertTable(d, { after: '0.0', rows: [['상자']] });
    const p = ops.parseTable(box.table);
    d.createTableInCellByPath(p.sec, p.para, JSON.stringify([{ controlIndex: p.ctrl, cellIndex: 0, cellParaIndex: 0 }]), 0, JSON.stringify({ rowCount: 2, colCount: 2 }));
    const r = ops.readTable(d, { table: box.table });
    expect([r.rows, r.cols, r.cells.length, r.cells[0].length]).toEqual([1, 1, 1, 1]);
    expect(r.nested?.[0]).toMatchObject({ row: 0, col: 0, rows: 2, cols: 2 });
    ops.fillCells(d, { table: r.nested[0].table, cells: [{ row: 1, col: 1, text: '안쪽' }] });
    expect(ops.readTable(d, { table: r.nested[0].table }).cells[1][1]).toBe('안쪽');
  });

  it('칸 채우기는 줄마다 글자 모양을 그대로 둔다 (둘째 줄이 첫 줄의 굵게 14pt 가 됐다)', () => {
    const d = blank(['앞']);
    const t = ops.insertTable(d, { after: '0.0', rows: [['머리'], ['제목줄\n본문줄']] });
    const p = ops.parseTable(t.table);
    d.applyCharFormatInCell(p.sec, p.para, p.ctrl, 1, 0, 0, 3, JSON.stringify({ bold: true, fontSize: 1400 }));
    ops.fillCells(d, { table: t.table, cells: [{ row: 1, col: 0, text: '새 제목\n새 본문\n셋째' }] });
    expect(ops.readTable(d, { table: t.table }).cells[1][0]).toBe('새 제목\n새 본문\n셋째');
    const at = (cp: number) => JSON.parse(d.getCellCharPropertiesAt(p.sec, p.para, p.ctrl, 1, cp, 0));
    expect(at(0).bold).toBe(true);
    expect(at(1).bold).toBe(false);
    ops.fillCells(d, { table: t.table, cells: [{ row: 1, col: 0, text: '하나' }] });
    expect(ops.readTable(d, { table: t.table }).cells[1][0]).toBe('하나');
  });

  it('긴 표는 줄 범위로 나눠 읽고, 잘린 결과는 read_table 인자로 안내한다', () => {
    const d = blank(['앞']);
    const t = ops.insertTable(d, { after: '0.0', rows: Array.from({ length: 30 }, (_, i) => [`줄${i}`, `값${i}`]) });
    const part = ops.readTable(d, { table: t.table, from_row: 10, row_count: 5 });
    expect(part).toMatchObject({ rows: 30, from_row: 10, to_row: 14 });
    expect(part.cells.map((r: string[]) => r[0])).toEqual(['줄10', '줄11', '줄12', '줄13', '줄14']);
    expect(checkArgs(tool('read_table'), { table: t.table, from_row: 10, row_count: 5 })).toBeUndefined();
    const [m] = toMessages([{ role: 'tool', results: [{ id: 'c0', name: 'read_table', output: 'x'.repeat(5_000) }] }], 1_200, 1_200);
    expect(m.content).toMatch(/from_row·row_count/);
    expect(m.content).not.toMatch(/pages/);
  });
});

describe('45차: 인자', () => {
  it('문단 자리를 숫자로 주면 거절한다 (0.10 이 0.1 이 되어 다른 문단을 지웠다)', () => {
    expect(checkArgs(tool('delete_paragraphs'), { ids: [0.1] })).toMatch(/따옴표/);
    const d = blank(Array.from({ length: 12 }, (_, i) => `문단${i}`));
    expect(() => ops.deleteParagraphs(d, { ids: [0.1] })).toThrow(/따옴표/);
    expect(texts(d)).toContain('문단1');
  });

  it('칸 채우기 항목에 text 가 빠지면 거절하고, 글로 준 행·열 번호는 받는다', () => {
    const d = blank(['앞']);
    const t = ops.insertTable(d, { after: '0.0', rows: [['항목', '금액'], ['인건비', '100']] });
    const args = { table: t.table, cells: [{ row: 1, col: 1, text: '200' }, { row: 1, col: 0 }] };
    expect(checkArgs(tool('fill_cells'), args)).toMatch(/2번째 항목/);
    expect(() => ops.fillCells(d, args)).toThrow(/text/);
    expect(ops.readTable(d, { table: t.table }).cells[1]).toEqual(['인건비', '100']);
    ops.fillCells(d, { table: t.table, cells: [{ row: '1', col: '1', text: '300' }] });
    expect(ops.readTable(d, { table: t.table }).cells[1][1]).toBe('300');
  });
});

describe('45차: 문단', () => {
  it('빈 누름틀로 끝나는 서식 줄 뒤에도 문단을 넣는다 (누름틀은 그 줄에 남는다)', () => {
    const d = blank(['신청인: ', '끝']);
    d.insertClickHereField(0, 0, 5, '이름', '', '신청인', true);
    ops.insertParagraphs(d, { after: '0.0', texts: ['새 문단'] });
    expect(texts(d)).toEqual(['신청인: ', '새 문단', '끝']);
    expect(JSON.parse(d.getFieldList())[0].location.paraIndex).toBe(0);
  });

  it('"문단 앞에서 쪽 나눔" 은 넣은 문단에 잇지 않는다 (2쪽이 4쪽이 됐다)', () => {
    const d = blank(['제목', '본문']);
    d.applyParaFormat(0, 1, JSON.stringify({ pageBreakBefore: true }));
    const before = d.pageCount();
    ops.insertParagraphs(d, { after: '0.1', texts: ['a', 'b'] });
    expect(d.pageCount()).toBe(before);
    expect(JSON.parse(d.getParaPropertiesAt(0, 1)).pageBreakBefore).toBe(true);
  });

  it('찾지 못하면 찾는 범위(머리말·각주 아님)를, 개체 문단 거절은 각주·누름틀까지 말한다. 되풀이 바꾸기는 결과에 알린다', () => {
    const d = blank(['광진 소식', '각주 문단']);
    expect(() => ops.replace(d, { find: '없는 글', replace: 'x' })).toThrow(/머리말/);
    d.insertFootnote(0, 1, 2);
    expect(() => ops.setParagraph(d, { id: '0.1', text: '새 글' })).toThrow(/각주/);
    expect(ops.replace(d, { find: '광진', replace: '광진구', all: true }).note).toMatch(/겹칩니다/);
  });

  it('칸 안의 표에서 찾은 곳에도 앞뒤 글을 준다', () => {
    const d = blank(['앞']);
    const box = ops.insertTable(d, { after: '0.0', rows: [['상자']] });
    const p = ops.parseTable(box.table);
    d.createTableInCellByPath(p.sec, p.para, JSON.stringify([{ controlIndex: p.ctrl, cellIndex: 0, cellParaIndex: 0 }]), 0, JSON.stringify({ rowCount: 1, colCount: 2 }));
    const inner = ops.readTable(d, { table: box.table }).nested[0].table;
    ops.fillCells(d, { table: inner, cells: [{ row: 0, col: 0, text: '가나 목표 다라' }, { row: 0, col: 1, text: '마바 목표 사아' }] });
    const m = ops.find(d, { text: '목표' }).matches;
    expect(m.map((x: { context?: string }) => x.context)).toEqual(['가나 [목표] 다라', '마바 [목표] 사아']);
  });
});

describe('45차: 묶음 모드·되돌리기', () => {
  it('큰 문서 모두 바꾸기가 고치기마다 쪽을 다시 나누지 않는다', () => {
    const d = blank(Array.from({ length: 1500 }, (_, i) => `${i}번째 문단에 할 일이 있다.`));
    const t0 = Date.now();
    expect(ops.replace(d, { find: '있다', replace: '있습니다', all: true }).replaced).toBe(1500);
    expect(Date.now() - t0).toBeLessThan(budget(5_000));
    expect(texts(d)[1499]).toBe('1499번째 문단에 할 일이 있습니다.');
  }, 120_000);

  it('플러그인이 마친 고치기 수를 센다 (화면이 응답으로 세면 시간 초과로 끊긴 호출이 빠졌다)', () => {
    const doc = HwpDocument.createEmpty();
    doc.createBlankDocument();
    doc.insertText(0, 0, 0, '가');
    const host = {
      read: <T>(fn: (d: HwpDocument) => T) => fn(doc),
      transaction: <T>(_l: string, fn: (tx: { doc: () => HwpDocument; deferPagination: () => void }) => T) => fn({ doc: () => doc, deferPagination: () => undefined }),
      events: { on: () => () => undefined },
      onDocumentSwap: () => () => undefined,
      automation: { registerCommand: () => undefined, execute: () => ({ ok: true }) },
    };
    const s = aiPlugin.activate(host as never) as Record<string, (...a: unknown[]) => unknown>;
    expect(s.aiSteps()).toBe(0);
    s.insertParagraphs({ after: '0.0', texts: ['나'] });
    expect(s.replace({ find: '없음', replace: 'x' })).toHaveProperty('error');
    s.replace({ find: '나', replace: '다' });
    expect(s.aiSteps()).toBe(2);
  });

  it('문서 문맥만으로 모델 창을 넘으면 문맥을 줄이고 요청 글은 남긴다', () => {
    const msgs = fitMessages([{ role: 'user', text: '빈칸 채워 줘', context: `빈칸(누름틀): ${'항목=값, '.repeat(3_000)}` }], 4_000);
    expect(msgs[0].content.length).toBeLessThanOrEqual(4_000);
    expect(msgs[0].content).toMatch(/list_fields/);
    expect(msgs[0].content.endsWith('요청: 빈칸 채워 줘')).toBe(true);
  });
});

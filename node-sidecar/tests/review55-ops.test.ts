/** 55차 리뷰 낮음1: 편집기 AI 표 자리 "구역.문단.번호" 의 큰 숫자(2^32 이상)가 엔진(WASM) 32비트 인자로 넘어가며 잘려
 *  다른 표를 읽고 고쳤다(0.4294967301.0 이 0.5.0 을 고침). 문단 자리는 JS 에서 문단 수와 견줘 거절했지만 표 자리는 엔진 오류에만 기댔다 */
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

const REPORT = join(__dirname, '..', 'samples', '4-보고서_디지털 행정 혁신 추진계획.hwpx');
const open = () => new HwpDocument(new Uint8Array(readFileSync(REPORT)));
const TWO32 = 2 ** 32;
const TWO31 = 2 ** 31;

/** 문서의 첫 본문 표 자리 */
function firstTable(doc: HwpDocument): { sec: number; para: number; ctrl: number; id: string } {
  const b = ops.outline(doc, { count: 100000 }).blocks.find((x: { tables?: Array<{ id: string }> }) => x.tables?.length);
  const id = b.tables[0].id as string;
  const [sec, para, ctrl] = id.split('.').map(Number);
  return { sec, para, ctrl, id };
}

describe('55차: 자리 표기의 큰 숫자', () => {
  it('엔진은 문단 번호 2^32+N 을 N 으로 자른다 (그래서 JS 에서 막아야 한다)', () => {
    const doc = open();
    const t = firstTable(doc);
    expect(doc.getTableDimensions(t.sec, t.para + TWO32, t.ctrl)).toBe(doc.getTableDimensions(t.sec, t.para, t.ctrl));
  });

  it('read_table: 문단·구역·번호가 2^32 만큼 큰 자리는 다른 표로 읽지 않고 거절한다', () => {
    const doc = open();
    const t = firstTable(doc);
    for (const fake of [`${t.sec}.${t.para + TWO32}.${t.ctrl}`, `${t.sec + TWO32}.${t.para}.${t.ctrl}`, `${t.sec}.${t.para}.${t.ctrl + TWO32}`]) {
      expect(() => ops.readTable(doc, { table: fake }), fake).toThrow(ops.OpError);
      expect(() => ops.readTable(doc, { table: fake }), fake).toThrow(/없습니다/);
    }
  });

  it('fill_cells: 잘린 자리로 실제 표를 고치지 않는다', () => {
    const doc = open();
    const t = firstTable(doc);
    const before = ops.readTable(doc, { table: t.id }).cells[0][0];
    const fake = `${t.sec}.${t.para + TWO32}.${t.ctrl}`;
    expect(() => ops.fillCells(doc, { table: fake, cells: [{ row: 0, col: 0, text: '가온시 잘못 채움' }] })).toThrow(ops.OpError);
    expect(ops.readTable(doc, { table: t.id }).cells[0][0]).toBe(before);
  });

  it('줄 넣기·지우기도 같은 거절', () => {
    const doc = open();
    const t = firstTable(doc);
    const rows = ops.readTable(doc, { table: t.id }).rows;
    const fake = `${t.sec}.${t.para + TWO32}.${t.ctrl}`;
    expect(() => ops.addRows(doc, { table: fake, after_row: 0 })).toThrow(ops.OpError);
    expect(() => ops.removeRows(doc, { table: fake, rows: [0] })).toThrow(ops.OpError);
    expect(ops.readTable(doc, { table: t.id }).rows).toBe(rows);
  });

  it('2^31 이상은 자리 표기 어디서든(문단·표·칸 안 표 경로) 없는 자리다', () => {
    const doc = open();
    const t = firstTable(doc);
    expect(() => ops.parsePara(`0.${TWO31}`)).toThrow(/없습니다/);
    expect(() => ops.parsePara(`${TWO31}.0`)).toThrow(/없습니다/);
    expect(() => ops.parseTable(`0.${TWO31}.0`)).toThrow(/없습니다/);
    expect(() => ops.parseTable(`${t.id}>${TWO31}.0.0`)).toThrow(/없습니다/);
    expect(() => ops.parseTable(`${t.id}>0.0.${TWO31}`)).toThrow(/없습니다/);
    expect(() => ops.setParagraph(doc, { id: `0.${TWO32}`, text: 'x' })).toThrow(/없습니다/);
    // 바로 아래 값은 꼴로는 받고(문서에 없을 뿐) 진짜 자리는 그대로 읽는다
    expect(ops.parseTable(`0.${TWO31 - 1}.0`).para).toBe(TWO31 - 1);
    expect(() => ops.readTable(doc, { table: `0.${TWO31 - 1}.0` })).toThrow(/없습니다/);
    expect(ops.readTable(doc, { table: t.id }).table).toBe(t.id);
  });
});

/** 편집기 AI 문서 연산 (studio-plugin/kordoc-ai-ops.mjs) — 실제 rhwp 엔진에서 읽고 고치고 HWP·HWPX 로 저장해 다시 읽는다 */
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
const report = () => new HwpDocument(new Uint8Array(readFileSync(REPORT)));
function blank(lines: string[] = ['첫 문단']) {
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  lines.forEach((t, i) => {
    if (i > 0) doc.splitParagraph(0, i - 1, doc.getParagraphLength(0, i - 1));
    doc.insertText(0, i, 0, t);
  });
  return doc;
}
const text = (doc: HwpDocument, id: string) => ops.outline(doc).blocks.find((b: { id: string }) => b.id === id)?.text;
/** 저장했다 다시 읽은 문서 (HWP·HWPX 둘 다) */
const reopen = (doc: HwpDocument, fmt: 'hwp' | 'hwpx') => new HwpDocument(fmt === 'hwp' ? doc.exportHwp() : doc.exportHwpx());

describe('읽기', () => {
  it('개요: 문단 자리·글·표', () => {
    const o = ops.outline(report());
    expect(o.total).toBeGreaterThan(20);
    const withTable = o.blocks.find((b: { tables?: unknown[] }) => b.tables);
    expect(withTable.tables[0].id).toMatch(/^0\.\d+\.0$/);
    expect(o.blocks.some((b: { text: string }) => b.text.includes('반복 문서 업무'))).toBe(true);
  });

  it('표 읽기: 격자', () => {
    const doc = report();
    const id = ops.outline(doc).blocks.find((b: { tables?: unknown[] }) => b.tables).tables[0].id;
    const t = ops.readTable(doc, { table: id });
    expect(t.cells.length).toBe(t.rows);
    expect(t.cells.flat().filter((c: string | null) => c !== null).join('')).not.toBe('');
  });

  it('찾기: 본문과 표 칸', () => {
    const r = ops.find(report(), { text: '디지털' });
    expect(r.count).toBeGreaterThan(1);
    expect(r.matches.some((m: { cell?: number }) => m.cell !== undefined)).toBe(true);
  });

  it('스타일 목록·모양, 내부 칸 이름은 숨김', () => {
    const doc = report();
    expect(ops.styles(doc).find((s: { name: string }) => s.name === '바탕글')?.kind).toBe('para');
    expect(ops.readStyle(doc, { name: '바탕글' }).size_pt).toBeGreaterThan(5);
    expect(ops.fields(doc).every((f: { name: string }) => !f.name.startsWith('__kordoc_'))).toBe(true);
  });

  it('잘못된 자리는 문서를 건드리지 않고 이유를 말한다', () => {
    const doc = blank();
    expect(() => ops.setParagraph(doc, { id: '0.99', text: 'x' })).toThrow(/없습니다/);
    expect(() => ops.readTable(doc, { table: 'abc' })).toThrow(/구역\.문단\.번호/);
  });
});

describe('고치기', () => {
  it('찾아 바꾸기: 여럿이면 몇 번째인지 묻고, all 은 모두', () => {
    const doc = blank(['사과 하나', '사과 둘']);
    expect(() => ops.replace(doc, { find: '사과', replace: '배' })).toThrow(/2곳/);
    expect(ops.replace(doc, { find: '사과', replace: '배', occurrence: 2 }).replaced).toBe(1);
    expect(text(doc, '0.1')).toBe('배 둘');
    expect(ops.replace(doc, { find: '사과', replace: '귤', all: true }).replaced).toBe(1);
    expect(text(doc, '0.0')).toBe('귤 하나');
  });

  it('표 칸 안 글도 바꾼다', () => {
    const doc = report();
    const before = ops.find(doc, { text: '디지털' }).count;
    ops.replace(doc, { find: '디지털', replace: 'AI', all: true });
    expect(ops.find(doc, { text: '디지털' }).count).toBe(0);
    expect(ops.find(doc, { text: 'AI' }).count).toBeGreaterThanOrEqual(before);
  });

  it('문단 넣기·바꾸기·지우기', () => {
    const doc = blank(['하나', '셋']);
    ops.insertParagraphs(doc, { after: '0.0', texts: ['둘', '둘 반'] });
    expect(ops.outline(doc).blocks.map((b: { text: string }) => b.text)).toEqual(['하나', '둘', '둘 반', '셋']);
    ops.setParagraph(doc, { id: '0.2', text: '둘과 반' });
    ops.deleteParagraphs(doc, { ids: ['0.1', '0.3'] });
    expect(ops.outline(doc).blocks.map((b: { text: string }) => b.text)).toEqual(['하나', '둘과 반']);
    expect(() => ops.insertParagraphs(doc, { after: '0.0', texts: ['a\nb'] })).toThrow(/줄바꿈/);
  });

  it('각주·표가 든 문단 뒤에 넣어도 앞 문단의 끝 글자와 개체가 그대로다 (나누기 자리는 캐럿 축)', () => {
    const doc = blank(['전자정부법에 따라 추진한다']);
    ops.insertFootnote(doc, { id: '0.0', after: '전자정부법', text: '법률 제1호' });
    ops.insertParagraphs(doc, { after: '0.0', texts: ['새 문단'] });
    expect(ops.outline(doc).blocks.map((b: { text: string }) => b.text)).toEqual(['전자정부법에 따라 추진한다', '새 문단']);
    // 각주는 앞 문단에 남는다 (새 문단으로 옮겨지지 않음)
    expect(JSON.parse(doc.getControlTextPositions(0, 1))).toEqual([]);
    // 표만 든 문단 뒤의 새 표·문단은 그 표 뒤에 선다
    const t = blank(['앞']);
    ops.insertTable(t, { after: '0.0', rows: [['a', 'b']] });
    ops.insertParagraphs(t, { after: '0.1', texts: ['※ 단위: 원'] });
    const blocks = ops.outline(t).blocks as Array<{ id: string; text: string; tables?: Array<{ id: string }> }>;
    const tableAt = blocks.findIndex((b) => b.tables?.length);
    expect(blocks.findIndex((b) => b.text === '※ 단위: 원')).toBeGreaterThan(tableAt);
  });

  it('표 넣기·칸 채우기·줄 넣고 빼기, 저장해도 남는다', () => {
    const doc = blank(['앞 문단']);
    const r = ops.insertTable(doc, { after: '0.0', rows: [['항목', '금액'], ['인건비', '100'], ['운영비', '']] });
    expect(r).toMatchObject({ rows: 3, cols: 2 });
    ops.fillCells(doc, { table: r.table, cells: [{ row: 2, col: 1, text: '50\n(추정)' }] });
    ops.addRows(doc, { table: r.table, after_row: 2, count: 1 });
    ops.fillCells(doc, { table: r.table, cells: [{ row: 3, col: 0, text: '합계' }] });
    ops.removeRows(doc, { table: r.table, rows: [1] });
    for (const fmt of ['hwp', 'hwpx'] as const) {
      const again = reopen(doc, fmt);
      const id = ops.outline(again).blocks.find((b: { tables?: unknown[] }) => b.tables).tables[0].id;
      expect(ops.readTable(again, { table: id }).cells, fmt).toEqual([['항목', '금액'], ['운영비', '50\n(추정)'], ['합계', '']]);
    }
    expect(() => ops.fillCells(doc, { table: r.table, cells: [{ row: 9, col: 0, text: 'x' }] })).toThrow(/칸이 없습니다/);
  });

  it('글자·문단 서식', () => {
    const doc = blank(['중요 안내 사항']);
    ops.formatText(doc, { id: '0.0', find: '중요', bold: true, color: '#ff0000', size_pt: 14 });
    const c = JSON.parse(doc.getCharPropertiesAt(0, 0, 0));
    expect(c).toMatchObject({ bold: true, textColor: '#ff0000', fontSize: 1400 });
    expect(JSON.parse(doc.getCharPropertiesAt(0, 0, 4)).bold).toBe(false);
    ops.formatParagraphs(doc, { ids: ['0.0'], align: 'center', line_spacing: 180, left_pt: 10, indent_pt: 5, before_pt: 10 });
    // 엔진은 px(96dpi)로 돌려준다: 10pt = 13.3px
    expect(JSON.parse(doc.getParaPropertiesAt(0, 0))).toMatchObject({ alignment: 'center', lineSpacing: 180, marginLeft: 13.3, indent: 6.7, spacingBefore: 13.3 });
    expect(() => ops.formatText(doc, { id: '0.0', color: 'red' })).toThrow(/#RRGGBB/);
    ops.formatText(doc, { id: '0.0', font: '맑은 고딕' });
    expect(JSON.parse(doc.getCharPropertiesAt(0, 0, 0)).fontFamily).toBe('맑은 고딕');
  });

  it('구역 첫 문단도 고치고, 첫 문단 지우기·같은 문단 두 번 지우기는 막는다', () => {
    const doc = blank(['제목', '가', '나', '다']);
    ops.setParagraph(doc, { id: '0.0', text: '새 제목' });
    expect(text(doc, '0.0')).toBe('새 제목');
    expect(() => ops.deleteParagraphs(doc, { ids: ['0.0'] })).toThrow(/첫 문단/);
    ops.deleteParagraphs(doc, { ids: ['0.1', '0.1'] });
    expect(ops.outline(doc).blocks.map((b: { text: string }) => b.text)).toEqual(['새 제목', '나', '다']);
  });

  it('수식 스크립트 안에서 찾은 글은 찾기·바꾸기에서 뺀다 (그 자리를 문단 글에 적용하면 앞 글이 지워진다)', () => {
    const doc = blank(['가나다라마바사']);
    doc.insertEquation(0, 0, 7, 'TOKEN', 1000, 0);
    expect(ops.find(doc, { text: 'TOKEN' }).count).toBe(0);
    expect(() => ops.replace(doc, { find: 'TOKEN', replace: 'X' })).toThrow(/찾지 못했습니다/);
    expect(text(doc, '0.0')).toBe('가나다라마바사');
  });

  it('바꿀 글의 줄바꿈·없는 표·잘못된 줄 수는 거절', () => {
    const doc = blank(['가']);
    expect(() => ops.replace(doc, { find: '가', replace: 'a\nb' })).toThrow(/줄바꿈/);
    expect(() => ops.addRows(doc, { table: '0.0.3', after_row: 0 })).toThrow(/표 0\.0\.3 이 없습니다/);
    const r = ops.insertTable(doc, { after: '0.0', rows: [['a\nb', 'c']] });
    expect(() => ops.addRows(doc, { table: r.table, after_row: 0, count: 0 })).toThrow(/count/);
    // 머리줄은 칸 안 모든 줄이 진하게
    const t = ops.parseTable(r.table);
    expect(JSON.parse(doc.getCellCharPropertiesAt(t.sec, t.para, t.ctrl, 0, 1, 0)).bold).toBe(true);
  });

  it('찾기는 대소문자를 가리고 순번·앞뒤 글을 준다, 누름틀 경계를 넘는 바꾸기·여러 곳 서식·잘못된 숫자는 거절', () => {
    const doc = blank(['IT 사업', 'Digital 전환과 security', 'AI·IT']);
    const f = ops.find(doc, { text: 'IT' });
    expect(f.count).toBe(2);
    expect(f.matches.map((m: { n: number }) => m.n)).toEqual([1, 2]);
    expect(f.matches[1].context).toBe('AI·[IT]');
    ops.replace(doc, { find: 'IT', replace: '정보화', all: true });
    expect(text(doc, '0.1')).toBe('Digital 전환과 security');
    expect(text(doc, '0.2')).toBe('AI·정보화');
    expect(() => ops.replace(doc, { find: '정보화', replace: 'x', occurrence: 1.5 })).toThrow(/occurrence/);

    const fd = blank(['성명: 끝']);
    fd.insertClickHereField(0, 0, 4, '이름을 쓰세요', '', '성명', true);
    ops.fillField(fd, { name: '성명', value: '홍길동' });
    expect(() => ops.replace(fd, { find: ': 홍', replace: ':김' })).toThrow(/누름틀/);
    ops.replace(fd, { find: '홍길동', replace: '김철수' });
    expect(ops.fields(fd)[0].value).toBe('김철수');
    // 같은 이름 누름틀이 여럿이면 모두 채운다 (이름으로 채우면 첫째만 채우고 성공이라 했다)
    const two = blank(['성명: 끝', '둘째 성명: 끝']);
    two.insertClickHereField(0, 0, 4, '이름', '', '성명', true);
    two.insertClickHereField(0, 1, 7, '이름', '', '성명', true);
    expect(ops.fillField(two, { name: '성명', value: '홍길동' })).toEqual({ name: '성명', filled: 2 });
    expect(ops.fields(two).map((f: { value: string }) => f.value)).toEqual(['홍길동', '홍길동']);
    // 누름틀이 든 표 칸은 통째로 바꾸지 않고 누름틀 채우기로 안내한다
    const cf = blank(['앞']);
    const ct = ops.insertTable(cf, { after: '0.0', rows: [['성명', '']] });
    const cp = ops.parseTable(ct.table);
    cf.insertClickHereFieldInCell(cp.sec, cp.para, cp.ctrl, 1, 0, 0, false, '이름', '', '성명칸', true);
    expect(() => ops.fillCells(cf, { table: ct.table, cells: [{ row: 0, col: 1, text: '홍길동' }] })).toThrow(/누름틀 "성명칸".*fill_field/);
    // 빈 누름틀이 찾은 글 사이에 있어도 거절
    const ed = blank(['가나다라']);
    ed.insertClickHereField(0, 0, 2, '안내', '', 'f', true);
    expect(() => ops.replace(ed, { find: '나다', replace: 'Z' })).toThrow(/누름틀/);
    expect(ops.fields(ed)[0].value).toBe('');

    const e = blank(['중요 사항은 중요하다']);
    expect(() => ops.formatText(e, { id: '0.0', find: '중요', bold: true })).toThrow(/여러 곳/);
    const r = ops.insertTable(e, { after: '0.0', rows: [['a', 0], ['b', 'c']] });
    expect(ops.readTable(e, { table: r.table }).cells[0][1]).toBe('0');
    expect(() => ops.removeRows(e, { table: r.table, rows: ['1', 1] })).toThrow(/정수/);

    // 본문 문단은 자르지 않고 끝까지 싣는다 (65차: 앞 400자만 받은 모델이 본 만큼으로 통째로 고쳐 썼다)
    const long = blank([`${'가'.repeat(399)}👍뒤`]);
    expect(ops.outline(long).blocks[0].text.endsWith('👍뒤')).toBe(true);
  });

  it('칸 안의 표: 바깥 표가 자리를 알려 주고, 읽기·채우기·찾아 바꾸기가 되고, 저장해도 남는다 (rhwp 샘플 inner-table-01)', () => {
    const NESTED = join(__dirname, '..', '..', 'scripts', 'e2e-ui', 'fixtures', 'inner-table-01.hwp');
    const doc = new HwpDocument(new Uint8Array(readFileSync(NESTED)));
    const outerId = ops.outline(doc).blocks.flatMap((b: { tables?: Array<{ id: string }> }) => b.tables ?? []).map((t: { id: string }) => t.id)[0];
    const outer = ops.readTable(doc, { table: outerId });
    expect(outer.nested?.length).toBeGreaterThan(0);
    const inner = outer.nested[0];
    expect(inner.table).toMatch(/^\d+\.\d+\.\d+>\d+\.\d+\.\d+$/);
    const t = ops.readTable(doc, { table: inner.table });
    expect([t.rows, t.cols]).toEqual([inner.rows, inner.cols]);
    const first = t.cells[0][1] as string;
    expect(first.length).toBeGreaterThan(0);
    // 찾기 결과는 안쪽 표 자리
    const hit = ops.find(doc, { text: first }).matches.find((m: { at: string }) => m.at === inner.table);
    expect(hit).toBeTruthy();
    ops.fillCells(doc, { table: inner.table, cells: [{ row: 1, col: 1, text: '채운 값\n둘째 줄' }] });
    ops.replace(doc, { find: first, replace: '바꾼 이름', occurrence: 1 + ops.find(doc, { text: first }).matches.findIndex((m: { at: string }) => m.at === inner.table) });
    for (const fmt of ['hwp', 'hwpx'] as const) {
      const again = ops.readTable(reopen(doc, fmt), { table: inner.table });
      expect(again.cells[1][1], fmt).toBe('채운 값\n둘째 줄');
      expect(again.cells[0][1], fmt).toBe('바꾼 이름');
    }
    // 안쪽 표가 든 바깥 칸은 채우지 않고, 안쪽 표의 줄은 넣지 않는다
    expect(() => ops.fillCells(doc, { table: outerId, cells: [{ row: inner.row, col: inner.col, text: 'x' }] })).toThrow(/표·그림/);
    expect(() => ops.addRows(doc, { table: inner.table, after_row: 0 })).toThrow(/칸 안의 표라 줄을/);
    expect(() => ops.readTable(doc, { table: `${outerId}>0.0.9` })).toThrow(/없습니다/);
  });

  it('새 스타일은 바탕 스타일 모양(글꼴·장평·간격)을 이어받는다', () => {
    const doc = report();
    const base = ops.readStyle(doc, { name: '개요 1' });
    ops.createStyle(doc, { name: '개요 1 굵게', based_on: '개요 1', bold: true });
    expect(ops.readStyle(doc, { name: '개요 1 굵게' })).toMatchObject({ ...base, name: '개요 1 굵게', bold: true });
  });

  it('잘못된 서식 값은 스타일을 만들거나 고치지 않고 거절', () => {
    const doc = blank(['가']);
    const before = ops.styles(doc).length;
    expect(() => ops.createStyle(doc, { name: '빨강', color: 'red' })).toThrow(/#RRGGBB/);
    expect(ops.styles(doc).length).toBe(before);
    expect(() => ops.editStyle(doc, { name: '바탕글', bold: true, size_pt: 0 })).toThrow(/size_pt/);
    expect(ops.readStyle(doc, { name: '바탕글' }).bold).toBe(false);
  });

  it('각주: 낱말 바로 뒤에 번호를 달고 글을 넣는다, 저장해도 남는다, 모호하거나 없는 자리는 거절', () => {
    const doc = blank(['전자정부법에 따라 추진한다', '둘째 문단']);
    expect(ops.insertFootnote(doc, { id: '0.0', after: '전자정부법', text: '「전자정부법」 제1조' })).toMatchObject({ id: '0.0', number: 1 });
    ops.insertFootnote(doc, { id: '0.1', text: '문단 끝 각주' });
    for (const fmt of ['hwp', 'hwpx'] as const) {
      const again = reopen(doc, fmt);
      // 문단의 컨트롤 가운데 각주인 것 (구역 첫 문단엔 구역·단 정의가 앞에 있다)
      const notes = [0, 1].map((p) => {
        for (let c = 0; c < 6; c++) { try { return JSON.parse(again.getFootnoteInfo(0, p, c)).texts.join(''); } catch { /* 각주 아님 */ } }
        return null;
      });
      // 글은 번호 자리(앞 칸) 뒤에 붙는다: 글 뒤에 빈칸이 남으면 번호가 글 뒤로 밀린 것
      expect(notes.map((n) => n?.trim()), fmt).toEqual(['「전자정부법」 제1조', '문단 끝 각주']);
      expect(notes.every((n) => n === n?.trimEnd()), fmt).toBe(true);
    }
    // 본문 글은 그대로 (각주 번호는 글자가 아니다)
    expect(text(doc, '0.0')).toBe('전자정부법에 따라 추진한다');
    expect(() => ops.insertFootnote(doc, { id: '0.0', after: '없는 글', text: 'x' })).toThrow(/찾지 못했습니다/);
    // 확장 한자(두 단위 글자) 뒤 낱말: 엔진 글자 자리는 코드 포인트
    const wide = blank(['𠀀𠀁 법령 근거 끝']);
    ops.insertFootnote(wide, { id: '0.0', after: '법령', text: '근거' });
    expect(JSON.parse(wide.getControlTextPositions(0, 0)).at(-1)).toBe(5);
    const twice = blank(['법 법']);
    expect(() => ops.insertFootnote(twice, { id: '0.0', after: '법', text: 'x' })).toThrow(/여러 곳/);
    expect(() => ops.insertFootnote(twice, { id: '0.0', text: 'a\nb' })).toThrow(/줄바꿈/);
  });

  it('스타일 만들기·고치기·걸기, 저장해도 남는다', () => {
    const doc = blank(['제목', '본문']);
    ops.createStyle(doc, { name: '보고서 제목', based_on: '바탕글', bold: true, size_pt: 18, align: 'center' });
    expect(() => ops.createStyle(doc, { name: '보고서 제목' })).toThrow(/이미 있습니다/);
    ops.applyStyle(doc, { ids: ['0.0'], style: '보고서 제목' });
    expect(JSON.parse(doc.getStyleAt(0, 0)).name).toBe('보고서 제목');
    ops.editStyle(doc, { name: '보고서 제목', new_name: '큰 제목', size_pt: 20 });
    for (const fmt of ['hwp', 'hwpx'] as const) {
      const again = reopen(doc, fmt);
      expect(JSON.parse(again.getStyleAt(0, 0)).name, fmt).toBe('큰 제목');
      expect(ops.readStyle(again, { name: '큰 제목' }), fmt).toMatchObject({ bold: true, size_pt: 20, align: 'center' });
    }
  });
});

describe('39차: 누름틀 경계·합친 칸', () => {
  const texts = (doc: InstanceType<typeof HwpDocument>) => Array.from({ length: doc.getParagraphCount(0) }, (_, i) => doc.getTextRange(0, i, 0, doc.getParagraphLength(0, i)));

  it('누름틀 바로 앞 글을 바꿔도 누름틀 값은 그대로다 (바꾼 글이 값으로 들어가 다음 채우기가 지우던 것)', () => {
    const doc = blank(['신청인: 끝']);
    doc.insertClickHereField(0, 0, 5, '이름', '', '신청인', true);
    ops.fillField(doc, { name: '신청인', value: '홍길동' });
    ops.replace(doc, { find: '신청인: ', replace: '신청인 : ' });
    expect(ops.fields(doc)[0].value).toBe('홍길동');
    ops.fillField(doc, { name: '신청인', value: '김철수' });
    expect(texts(doc)).toEqual(['신청인 : 김철수끝']);
  });

  it('400자 넘는 문단을 훨씬 짧은 글로 통째로 고쳐 쓰면 거절한다 (본 앞부분만으로 고쳐 써 뒷문장이 사라지던 것)', () => {
    const long = Array.from({ length: 30 }, (_, i) => `${i + 1}번째 문장은 사업 추진 근거를 설명합니다.`).join(' ');
    const doc = blank(['제목', long]);
    expect(() => ops.setParagraph(doc, { id: '0.1', text: long.slice(0, 399) })).toThrow(/replace_text/);
    expect(texts(doc)[1]).toBe(long);
    // 길이가 비슷한 고쳐 쓰기·짧은 문단은 그대로 된다
    ops.setParagraph(doc, { id: '0.1', text: long.replace('1번째', '첫째') });
    ops.setParagraph(doc, { id: '0.0', text: '새 제목' });
    expect(texts(doc)[0]).toBe('새 제목');
  });

  it('빈 누름틀 바로 앞 글을 바꾸면 그 글이 값으로 들어가므로 거절한다', () => {
    const doc = blank(['가나다라']);
    doc.insertClickHereField(0, 0, 2, '안내', '', 'f', true);
    expect(() => ops.replace(doc, { find: '가나', replace: 'Z' })).toThrow(/누름틀/);
  });

  it('합친 칸에 덮인 자리는 채우지 않고 합친 칸이 시작하는 자리를 알려 준다 (합친 칸 글을 덮던 것)', () => {
    const doc = blank(['앞']);
    const t = ops.insertTable(doc, { after: '0.0', rows: [['구분', '세부', '금액'], ['인건비', '수당', '100'], ['', '여비', '50']] }) as { table: string };
    const p = ops.parseTable(t.table);
    doc.mergeTableCells(p.sec, p.para, p.ctrl, 1, 0, 2, 0);
    expect(() => ops.fillCells(doc, { table: t.table, cells: [{ row: 2, col: 0, text: '' }] })).toThrow(/\(1, 0\)/);
    expect((ops.readTable(doc, { table: t.table }) as { cells: unknown[][] }).cells[1][0]).toBe('인건비');
  });
});

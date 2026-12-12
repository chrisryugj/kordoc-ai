/**
 * 양식 채우기의 표 칸 다루기: 문서 차례 표 번호, 선택지 칸(□·[ ] 상자) 쓰기.
 *
 * 선택지 칸에 kordoc 채우기로 칸 글 전체를 넣으면 칸의 문단·글자 모양이 한 문단으로 합쳐지고("[  ]단독감리     [  ]통합감리" 의 띄어쓰기도),
 * "[ ] 책임 [ ] 참여" 꼴은 칸을 못 찾거나(법령 서식 [ ] 칸 52개 중 31개) 엉뚱한 칸에 붙었다.
 * 칸 목록 자리 옆에서 같은 선택지 글의 칸을 찾아 상자 글자만 바꾼다(patchHwpxBlocks 칸 편집: 바뀐 글자 run 만 고친다).
 */

import { openHwpxDocument, patchHwpxBlocks, type BlockEdit, type FormFieldSchema, type IRBlock } from 'kordoc';

/** 표 블록마다 문서 차례 표 번호(칸 안 표는 그 표 바로 뒤: 채우기 결과 target 의 표 번호와 같다)와 최상위 블록 번호 */
export function eachTable(blocks: IRBlock[], visit: (b: IRBlock, index: number, top: number | undefined) => void) {
  let n = 0;
  const walk = (list: IRBlock[], top: boolean) => {
    list.forEach((b, i) => {
      if (b.type !== 'table' || !b.table) return;
      visit(b, n++, top ? i : undefined);
      for (const row of b.table.cells) for (const c of row) if (c?.blocks?.length) walk(c.blocks, false);
    });
  };
  walk(blocks, true);
}

/** 선택 상자: □·☐ 빈 상자, ■·☑·▣ 고른 상자, 대괄호 꼴 "[ ]" 빈 상자와 "[√]"·"[V]"·"[v]"·"[○]" 고른 상자 (화면 src/components/fill/choices.ts 와 같다) */
const BOX = /[□☐■☑▣]|\[[^\S\n]*[√✓✔Vv○]?[^\S\n]*\]/;
const BOXES = new RegExp(BOX.source, 'g');
const CHECKED = /^(?:[■☑▣]|\[[^\S\n]*[√✓✔Vv○][^\S\n]*\])$/;
const marksOf = (v: string) => [...v.matchAll(BOXES)].map((m) => CHECKED.test(m[0]));
export const hasBox = (v: string) => BOX.test(v);
/** 상자를 하나로 보고 띄어쓰기를 지운 글: 고른 상자만 바꾼 선택지 글은 원래 칸 글과 같다 */
const unboxed = (t: string) => t.replace(BOXES, '□').replace(/\s+/g, '');

/** 원래 칸 글의 상자를 marks 대로: 바뀌는 상자만 [√]·[ ] 또는 ☑·□ 로, 나머지 글은 그대로 */
function markBoxes(text: string, marks: boolean[]): string {
  let k = -1;
  return text.replace(BOXES, (box) => {
    k++;
    const was = CHECKED.test(box);
    const now = marks[k] ?? was;
    if (now === was) return box;
    return box.startsWith('[') ? (now ? '[√]' : '[ ]') : (now ? '☑' : '□');
  });
}

export interface ChoiceCell { name: string; table: number; row: number; col: number; marks: boolean[]; was: string }

/** 보낸 값 가운데 선택지 칸 값(칸 목록에서 그 이름 앞 칸의 기존 값과 상자만 다른 글)과 그 칸 자리.
 *  자리는 칸 목록 자리 줄의 그 열부터 오른쪽으로 같은 선택지 글인 첫 칸(머리 줄 아래 값 칸이면 같은 열) */
export function choiceCells(values: Record<string, string>, fields: Array<FormFieldSchema & { table?: number }>, tables: string[][][]): ChoiceCell[] {
  const out: ChoiceCell[] = [];
  for (const [name, v] of Object.entries(values)) {
    if (!BOX.test(v)) continue;
    const f = fields.find((x) => x.label === name);
    if (!f || f.table === undefined || !BOX.test(f.value) || unboxed(f.value) !== unboxed(v)) continue;
    const row = tables[f.table]?.[f.row] ?? [];
    const col = row.findIndex((t, c) => c >= f.col && unboxed(t) === unboxed(f.value));
    if (col >= 0) out.push({ name, table: f.table, row: f.row, col, marks: marksOf(v), was: row[col] });
  }
  return out;
}

/** 선택지 칸의 상자 글자만 바꾼다. 최상위 표만(칸 안 표는 칸 편집이 없다), 세션 칸 글이 칸 찾기 글과 다르면 건너뛴다.
 *  돌려줌: 바꾼 문서와 쓴 칸(text: 바꾼 뒤 칸 글). 바꾼 뒤 다시 읽어 한 칸이라도 그 글이 아니면 아무것도 바꾸지 않는다(kordoc 채우기로 넘긴다) */
export async function writeChoiceCells(buf: ArrayBuffer, cells: ChoiceCell[]): Promise<{ buffer: ArrayBuffer; written: Array<ChoiceCell & { text: string }> }> {
  const none = { buffer: buf, written: [] };
  if (!cells.length) return none;
  const topOf = (blocks: IRBlock[]) => {
    const m = new Map<number, number>();
    eachTable(blocks, (_b, t, top) => { if (top !== undefined) m.set(t, top); });
    return m;
  };
  const session = await openHwpxDocument(buf);
  const tops = topOf(session.blocks);
  const edits = new Map<number, NonNullable<BlockEdit['cells']>>();
  const planned: Array<ChoiceCell & { text: string; top: number }> = [];
  for (const c of cells) {
    const top = tops.get(c.table);
    const now = top === undefined ? '' : session.blocks[top]?.table?.cells[c.row]?.[c.col]?.text ?? '';
    if (top === undefined || !now || unboxed(now) !== unboxed(c.was)) continue;
    const text = markBoxes(now, c.marks);
    planned.push({ ...c, text, top });
    if (text !== now) edits.set(top, [...(edits.get(top) ?? []), { row: c.row, col: c.col, text }]);
  }
  if (!planned.length) return none;
  if (!edits.size) return { buffer: buf, written: planned };
  const r = await patchHwpxBlocks(new Uint8Array(buf), [...edits].map(([blockIndex, list]) => ({ blockIndex, cells: list })));
  if (!r.success || !r.data) return none;
  const out = r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength) as ArrayBuffer;
  const after = (await openHwpxDocument(out)).blocks;
  const sq = (t: string) => t.replace(/\s+/g, '');
  const ok = planned.every((c) => sq(after[c.top]?.table?.cells[c.row]?.[c.col]?.text ?? '') === sq(c.text));
  return ok ? { buffer: out, written: planned } : none;
}

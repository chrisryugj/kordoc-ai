/**
 * 양식 채우기의 표 칸 다루기: 문서 차례 표 번호, 선택지 칸(□·[ ] 상자) 쓰기.
 *
 * 선택지 칸에 kordoc 채우기로 칸 글 전체를 넣으면 칸의 문단·글자 모양이 한 문단으로 합쳐지고("[  ]단독감리     [  ]통합감리" 의 띄어쓰기도),
 * "[ ] 책임 [ ] 참여" 꼴은 칸을 못 찾거나(법령 서식 [ ] 칸 52개 중 31개) 엉뚱한 칸에 붙었다.
 * 칸 목록 자리 옆에서 같은 선택지 글의 칸을 찾아 상자 글자만 바꾼다: 그 칸의 구역 XML 에서 상자 글자 자리만 바꿔 끼운다(글자 모양·위첨자 run·문단은 그대로).
 * 예전엔 칸 글 전체를 kordoc 칸 편집(patchHwpxBlocks)으로 다시 써서, 칸 안 표에 든 선택지(항공사업법 휴업·폐업 신고서)는 바깥 칸에 글이 덧붙어
 * 넣지 못했고, 위첨자가 든 칸(□<sup>예</sup>)은 "<sup>" 표시가 글자로 들어갔다(63차).
 */

import JSZip from 'jszip';
import { applySplices, buildParagraphSplices, scanSectionXml, type FormFieldSchema, type IRBlock, type ScanCell, type ScanTable, type SpliceEdit } from 'kordoc';
import { entryText } from '../files/zip-read.js';
import { parseBytes } from '../converter/index.js';
import { redactText } from '../redact/rules.js';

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

/** 보낸 값 가운데 선택지 칸 값(칸 목록에서 그 이름 칸의 기존 값과 상자만 다른 글)과 그 칸 자리.
 *  자리는 칸 목록 자리 줄의 그 열부터 오른쪽으로 같은 선택지 글인 첫 칸(머리 줄 아래 값 칸이면 같은 열).
 *  같은 이름·같은 선택지 글의 칸이 여러 곳이면(서식 제목과 끝 문장에 되풀이한 "[ ] 휴업 [ ] 폐업") 그 칸 모두: 같은 물음이라 같은 답이다.
 *  예전엔 앞 칸 하나만 보아, 앞 칸이 다른 글이면 선택지 칸이 아니라고 넘겼고 kordoc 채우기는 같은 이름 칸이 둘이라 넣지 않았다.
 *  places(칸 목록 자리)를 받은 이름은 그 자리 칸만: 같은 이름이 다른 사람 줄에도 있으면(청구인 1·2·3 의 "문자 수신 여부") 같은 물음이 아니다.
 *  자리 밖의 같은 칸은 바꾸지 않고 이름을 elsewhere 로 돌려준다(64차: 청구인 1 만 골랐는데 세 칸이 체크됐다) */
export function choiceCells(values: Record<string, string>, fields: Array<FormFieldSchema & { table?: number }>, tables: string[][][],
  places?: Record<string, Array<{ row: number; col: number; table?: number }>>): { cells: ChoiceCell[]; elsewhere: string[] } {
  const out: ChoiceCell[] = [];
  const elsewhere: string[] = [];
  for (const [name, v] of Object.entries(values)) {
    if (!BOX.test(v)) continue;
    const seen = new Set<string>();
    const all = fields.filter((x) => x.label === name && x.table !== undefined && BOX.test(x.value) && unboxed(x.value) === unboxed(v));
    const at = places?.[name];
    const placed = at?.length ? all.filter((x) => at.some((p) => p.row === x.row && p.col === x.col && (p.table === undefined || p.table === x.table))) : all;
    if (placed.length && placed.length < all.length) elsewhere.push(name);
    for (const f of placed) {
      const row = tables[f.table!]?.[f.row] ?? [];
      const col = row.findIndex((t, c) => c >= f.col && unboxed(t) === unboxed(f.value));
      const at = `${f.table}:${f.row}:${col}`;
      if (col < 0 || seen.has(at)) continue;
      seen.add(at);
      out.push({ name, table: f.table!, row: f.row, col, marks: marksOf(v), was: row[col] });
    }
  }
  return { cells: out, elsewhere };
}

/** 상자 비교용 글: 위첨자·아래첨자 표시(kordoc 읽기의 <sup>)를 빼고 상자를 하나로 본 글 (구역 XML 에는 첨자 표시가 없다) */
const plainBoxed = (t: string) => unboxed(t.replace(/<\/?su[bp]>/g, ''));

/** 칸 안 표가 없는 칸(글이 든 맨 안쪽 칸). key: 표·행·열, inside: 이 칸을 품은 바깥 칸들의 key */
type Leaf<T> = { key: string; inside: string[]; text: string; cell: T };

/** 읽은 문서(IR)의 맨 안쪽 칸을 문서 차례로 (칸 안 표는 그 칸 자리에서 펼친다). 표 번호는 eachTable 차례 */
function irLeaves(blocks: IRBlock[]): Array<Leaf<null>> {
  const index = new Map<unknown, number>();
  eachTable(blocks, (b, t) => index.set(b.table, t));
  const out: Array<Leaf<null>> = [];
  const walk = (list: IRBlock[], inside: string[], depth: number) => {
    if (depth > 8) return;
    for (const b of list) {
      if (b.type !== 'table' || !b.table) continue;
      const t = index.get(b.table);
      const seen = new Set<unknown>();
      b.table.cells.forEach((row, r) => row.forEach((c, k) => {
        // 합친 칸은 덮인 자리마다 같은 칸이 다시 올 수 있다
        if (!c || seen.has(c)) return;
        seen.add(c);
        const key = `${t}:${r}:${k}`;
        const nested = (c.blocks ?? []).filter((x) => x.type === 'table');
        if (nested.length) walk(c.blocks!, [...inside, key], depth + 1);
        else out.push({ key, inside, text: c.text ?? '', cell: null });
      }));
    }
  };
  walk(blocks, [], 0);
  return out;
}

/** 구역 XML 스캔의 맨 안쪽 칸을 문서 차례로 (구역 차례 → 최상위 표 → 줄 → 칸, 칸 안 표는 그 자리에서) */
function scanLeaves(sections: Array<{ index: number; xml: string; tables: ScanTable[] }>): Array<Leaf<{ section: number; cell: ScanCell }>> {
  const out: Array<Leaf<{ section: number; cell: ScanCell }>> = [];
  const walk = (section: number, tables: ScanTable[], depth: number) => {
    if (depth > 8) return;
    for (const t of tables) {
      if (t.deleted || t.channel) continue;
      for (const row of t.rows) for (const c of row) {
        if (c.tables.length) walk(section, c.tables, depth + 1);
        else out.push({ key: '', inside: [], text: c.paragraphs.map((p) => p.text).join('\n'), cell: { section, cell: c } });
      }
    }
  };
  for (const s of sections) walk(s.index, s.tables, 0);
  return out;
}

/** 문단의 hp:t 글(안의 태그 hp:fwSpace 등은 빼고)과 글자마다 XML 자리. 엔티티(&amp; 등)는 글자 하나로 그 길이만큼 */
function tChars(xml: string, p: ScanCell['paragraphs'][number]): { text: string; at: number[]; len: number[] } {
  let text = '';
  const at: number[] = [];
  const len: number[] = [];
  for (const t of p.tRanges) {
    if (t.selfClosing) continue;
    for (let i = t.contentStart; i < t.contentEnd;) {
      if (xml[i] === '<') { const e = xml.indexOf('>', i); i = e < 0 || e >= t.contentEnd ? t.contentEnd : e + 1; continue; }
      const e = xml[i] === '&' ? xml.indexOf(';', i) : -1;
      const n = e > i && e < t.contentEnd ? e - i + 1 : 1;
      text += n > 1 ? '\0' : xml[i];
      at.push(i);
      len.push(n);
      i += n;
    }
  }
  return { text, at, len };
}

/** 칸의 상자 글자만 marks 대로 바꿀 자리들. 상자 수가 다르거나 상자가 태그·run 경계로 갈렸으면 null */
function boxSplices(xml: string, cell: ScanCell, marks: boolean[]): SpliceEdit[] | null {
  const out: SpliceEdit[] = [];
  let k = 0;
  for (const p of cell.paragraphs) {
    const { text, at, len } = tChars(xml, p);
    for (const m of text.matchAll(BOXES)) {
      const was = CHECKED.test(m[0]);
      const now = marks[k] ?? was;
      k++;
      if (now === was) continue;
      const a = m.index;
      const b = a + m[0].length - 1;
      // 상자 글자가 XML 에서 이어져 있어야 한 번에 바꾼다("[" 와 "]" 사이에 태그·run 경계가 끼면 건드리지 않는다)
      for (let j = a; j < b; j++) if (at[j] + len[j] !== at[j + 1]) return null;
      out.push({ start: at[a], end: at[b] + len[b], replacement: m[0].startsWith('[') ? (now ? '[√]' : '[ ]') : (now ? '☑' : '□') });
    }
  }
  return k === marks.length ? out : null;
}

async function scanSections(zip: JSZip) {
  const names = Object.keys(zip.files).filter((n) => /^Contents\/section\d+\.xml$/i.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/i.exec(a)![1]) - Number(/(\d+)\.xml$/i.exec(b)![1]));
  return Promise.all(names.map(async (name, index) => {
    const xml = (await entryText(zip, name)) ?? '';
    return { name, index, xml, tables: scanSectionXml(xml, index).tables };
  }));
}

async function packHwpx(zip: JSZip): Promise<ArrayBuffer> {
  // HWPX 규칙: mimetype 은 맨 앞·압축 없음
  const mimetype = await zip.file('mimetype')?.async('uint8array');
  if (mimetype) zip.file('mimetype', mimetype, { compression: 'STORE' });
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** 선택지 칸의 상자 글자만 바꾼다. 칸 안 표에 든 선택지도: 읽은 문서와 구역 XML 의 맨 안쪽 칸을 문서 차례로 놓고, 같은 선택지 글의 칸 가운데
 *  몇 번째인지로 맞춘다. blocks 는 buf 를 칸 찾기와 같이(layoutTables keep) 읽은 것.
 *  돌려줌: 바꾼 문서와 쓴 칸(text: 바꾼 뒤 칸 글). 바꾼 뒤 다시 읽어 한 칸이라도 그 글이 아니면 아무것도 바꾸지 않는다(kordoc 채우기로 넘긴다).
 *  reread: 바꾼 문서의 표 칸 글을 읽는 길(채우기가 같은 바이트를 다시 읽지 않게 제 읽기를 넘긴다), 못 읽으면 null */
export async function writeChoiceCells(buf: ArrayBuffer, cells: ChoiceCell[], blocks: IRBlock[],
  reread: (b: ArrayBuffer) => Promise<string[][][] | null> = rereadTables): Promise<{ buffer: ArrayBuffer; written: Array<ChoiceCell & { text: string }> }> {
  const none = { buffer: buf, written: [] };
  if (!cells.length) return none;
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(buf); } catch { return none; }
  const sections = await scanSections(zip);
  const ir = irLeaves(blocks);
  const xmlLeaves = scanLeaves(sections);
  const edits = new Map<number, SpliceEdit[]>();
  const planned: Array<ChoiceCell & { text: string }> = [];
  const used = new Set<ScanCell>();
  for (const c of cells) {
    const want = plainBoxed(c.was);
    const key = `${c.table}:${c.row}:${c.col}`;
    // 그 칸 자체이거나, 칸 안 표에서 같은 선택지 글의 칸 하나
    const own = ir.filter((l) => (l.key === key || l.inside.includes(key)) && plainBoxed(l.text) === want);
    if (own.length !== 1) continue;
    const same = ir.filter((l) => plainBoxed(l.text) === want);
    const xmlSame = xmlLeaves.filter((l) => plainBoxed(l.text) === want);
    // 읽은 문서와 XML 의 같은 글 칸 수가 다르면 몇 번째로 맞출 수 없다
    if (same.length !== xmlSame.length) continue;
    const target = xmlSame[same.indexOf(own[0])]!.cell;
    if (used.has(target.cell)) continue;
    const s = boxSplices(sections[target.section].xml, target.cell, c.marks);
    if (!s) continue;
    used.add(target.cell);
    edits.set(target.section, [...(edits.get(target.section) ?? []), ...s]);
    planned.push({ ...c, text: markBoxes(c.was, c.marks) });
  }
  if (planned.length !== cells.length) return none;
  if (!edits.size) return { buffer: buf, written: planned };
  for (const [i, list] of edits) zip.file(sections[i].name, applySplices(sections[i].xml, list));
  const out = await packHwpx(zip);
  const after = await reread(out);
  if (!after) return none;
  const sq = (t: string) => t.replace(/\s+/g, '');
  const ok = planned.every((c) => sq(after[c.table]?.[c.row]?.[c.col] ?? '') === sq(c.text));
  return ok ? { buffer: out, written: planned } : none;
}

/** 칸 찾기와 같이 읽은 표 칸 글(eachTable 차례) */
async function rereadTables(b: ArrayBuffer): Promise<string[][][] | null> {
  // 큰 문서(풀린 XML 30MB~)는 작업자에서 읽는다(parseBytes)
  const r = await parseBytes(Buffer.from(b), { layoutTables: 'keep', keepTrailingEmptyCols: true, reflowPages: false });
  if (!r.success) return null;
  const after: string[][][] = [];
  eachTable(r.blocks, (x) => after.push(x.table!.cells.map((row) => row.map((c) => c?.text ?? ''))));
  return after;
}

/** 표 칸(eachTable 차례 표 번호·격자 행·열)과 그 칸의 지금 글 */
export interface CellAt { table: number; row: number; col: number; was: string }

/** 값이 든 문서를 양식으로 쓴 명부 채우기에서 앞 사람의 개인정보 칸을 비운다. kordoc 채우기는 이름으로 칸을 찾아 같은 이름 칸이 둘이면 넣지 않거나
 *  앞 칸만 바꿔, 둘째 칸(보호자·동석인 줄)의 번호가 만든 문서마다 남았다 → 칸 자리로 찾아 글이 그대로인 칸만 비운다.
 *  칸 안 이름표("전화: 010-…")가 있으면 개인정보 글자만 지운다. 글이 다른 칸(자리를 못 맞춤)은 두고, 부르는 쪽이 다시 읽어 남은 값을 알린다 */
export async function clearCells(buf: ArrayBuffer, cells: CellAt[]): Promise<ArrayBuffer> {
  if (!cells.length) return buf;
  const zip = await JSZip.loadAsync(buf);
  const sections = await scanSections(zip);
  const tables: Array<{ section: number; table: ScanTable }> = [];
  const walk = (section: number, list: ScanTable[], depth: number) => {
    if (depth > 8) return;
    for (const t of list) {
      if (t.deleted || t.channel) continue;
      tables.push({ section, table: t });
      for (const row of t.rows) for (const c of row) walk(section, c.tables, depth + 1);
    }
  };
  for (const s of sections) walk(s.index, s.tables, 0);
  const squash = (t: string) => t.replace(/<\/?su[bp]>/g, '').replace(/\s+/g, '');
  const edits = new Map<number, SpliceEdit[]>();
  const gone: string[] = [];
  for (const c of cells) {
    const at = tables[c.table];
    const cell = at?.table.cellByAnchor.get(`${c.row},${c.col}`);
    if (!cell || cell.tables.length || cell.paragraphs.some((p) => p.inTextbox) || squash(cell.paragraphs.map((p) => p.text).join('')) !== squash(c.was)) continue;
    const { xml } = sections[at.section];
    const list = edits.get(at.section) ?? [];
    const tagged = /[:：]/.test(c.was);
    for (const p of cell.paragraphs) {
      let left = '';
      if (tagged) {
        left = p.text;
        for (const h of [...redactText(p.text).hits].reverse()) left = left.slice(0, h.index) + left.slice(h.index + h.length);
        if (left === p.text) continue;
      }
      list.push(...(buildParagraphSplices(p, left, xml) ?? []));
      // 글이 바뀐 문단의 줄 배치 캐시는 지운다(어긋난 캐시는 한글이 문서 변조로 경고한다)
      const seg = /<((?:\w+:)?linesegarray)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1>)/.exec(xml.slice(p.start, xml.indexOf('</hp:p>', p.start) + 1 || undefined));
      if (seg) list.push({ start: p.start + seg.index, end: p.start + seg.index + seg[0].length, replacement: '' });
    }
    edits.set(at.section, list);
    gone.push(c.was.trim());
  }
  if (!edits.size) return buf;
  for (const [i, list] of edits) zip.file(sections[i].name, applySplices(sections[i].xml, list));
  // 미리보기 글(탐색기·한글 열기 창)에도 앞 사람 값이 남지 않게
  const prv = zip.file('Preview/PrvText.txt');
  if (prv) {
    const raw = await prv.async('nodebuffer');
    const wide = raw.length > 1 && (raw[1] === 0 || (raw[0] === 0xff && raw[1] === 0xfe));
    let text = raw.toString(wide ? 'utf16le' : 'utf8');
    for (const g of gone) text = text.split(g.replace(/\s+/g, ' ')).join('');
    zip.file('Preview/PrvText.txt', Buffer.from(text, wide ? 'utf16le' : 'utf8'));
  }
  return packHwpx(zip);
}

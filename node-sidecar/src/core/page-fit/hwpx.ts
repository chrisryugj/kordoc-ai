/** 쪽 다듬기용 HWPX XML 손질: 최상위 문단 찾기, 문단 모양 복제, 표 제목 줄 표시, 줄 배치 정보 지우기
 *
 * 근거: HWPX(OWPML) header 의 hh:paraPr(hh:breakSetting keepWithNext·hh:lineSpacing·hh:margin), 본문 hp:p paraPrIDRef,
 * 표 hp:tbl repeatHeader(한컴 도움말 「제목 줄 자동 반복」)와 칸 hp:tc header(「제목 셀」). 고칠 문단은 원래 문단 모양을 복제한
 * 새 문단 모양(새 id)으로 바꿔 단다(같은 모양을 쓰는 다른 문단은 그대로).
 */

import { scanSectionXml } from 'kordoc';

export interface TopPara {
  /** 구역 안 최상위 문단 차례 */
  index: number;
  start: number;
  /** 여는 태그 끝('>' 다음) */
  openEnd: number;
  /** 닫는 태그 끝 */
  end: number;
  paraPr: string;
  /** hp:p pageBreak="1" (문단 앞 쪽 나누기) */
  pageBreak: boolean;
  text: string;
  /** 이 문단 안 최상위 표의 여는 태그 위치 */
  tables: number[];
  /** 글도 개체도 없는 빈 문단 */
  blank: boolean;
}

export interface TopTable {
  start: number;
  /** 머리 칸 글 (첫 줄) */
  head: string[];
  /** 제목 줄로 표시할 줄 수 (0 이면 제목 줄로 볼 만한 줄이 없음) */
  headRows: number;
  /** 이미 제목 줄이 쪽마다 다시 나오게 돼 있음 */
  repeats: boolean;
  /** 쪽 경계에서 나누지 않는 표 (pageBreak="NONE") */
  noSplit: boolean;
  /** 머리 줄들의 hp:tc 여는 태그 위치 */
  headCells: number[];
}

const P_TAG = /<hp:p[\s>/]|<\/hp:p>/g;
const LINESEG = /<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>|<hp:linesegarray\s*\/>/g;
const attr = (tag: string, name: string) => new RegExp(`\\s${name}=(["'])(.*?)\\1`).exec(tag)?.[2];

/** 속성 값을 바꾸거나(있으면) 여는 태그 끝에 더한다 */
export function setAttr(tag: string, name: string, value: string): string {
  const re = new RegExp(`(\\s${name}=)(["'])(.*?)\\2`);
  if (re.test(tag)) return tag.replace(re, `$1"${value}"`);
  return tag.replace(/\s*(\/?>)$/, ` ${name}="${value}"$1`);
}

/** 구역의 최상위 문단 (표·글상자·머리말 속 문단은 빼고) */
export function topParas(xml: string): TopPara[] {
  const scan = scanSectionXml(xml, 0);
  const texts = new Map(scan.bodyParagraphs.filter((p) => p.kind === 'body').map((p) => [p.start, p.text]));
  const tables = scan.tables.filter((t) => t.topLevel).map((t) => t.start);
  const out: TopPara[] = [];
  let depth = 0;
  let open: { start: number; openEnd: number; tag: string } | undefined;
  for (const m of xml.matchAll(P_TAG)) {
    const at = m.index!;
    if (m[0] === '</hp:p>') {
      depth--;
      if (depth === 0 && open) out.push(para(xml, open, at + m[0].length, out.length, texts, tables));
      continue;
    }
    const close = xml.indexOf('>', at);
    const tag = xml.slice(at, close + 1);
    if (tag.endsWith('/>')) continue;
    if (depth === 0) open = { start: at, openEnd: close + 1, tag };
    depth++;
  }
  return out;
}

function para(xml: string, open: { start: number; openEnd: number; tag: string }, end: number, index: number, texts: Map<number, string>, tables: number[]): TopPara {
  const inner = xml.slice(open.openEnd, end - '</hp:p>'.length);
  const mine = tables.filter((t) => t > open.start && t < end);
  const bare = inner.replace(LINESEG, '').replace(/<hp:run\b[^>]*\/>|<hp:run\b[^>]*>|<\/hp:run>|<hp:t\s*\/>|<hp:t>\s*<\/hp:t>/g, '').trim();
  return {
    index, start: open.start, openEnd: open.openEnd, end,
    paraPr: attr(open.tag, 'paraPrIDRef') ?? '0',
    pageBreak: attr(open.tag, 'pageBreak') === '1',
    text: (texts.get(open.start) ?? '').replace(/\s+/g, ' ').trim(),
    tables: mine,
    blank: !bare,
  };
}

/** 머리 칸으로 볼 만한 글: 비어 있지 않고 짧으며 숫자·금액만은 아님 */
const headLike = (s: string) => s.length > 0 && s.length <= 25 && !/^[\d\s,.%·~()\-원명건개월일년]+$/.test(s);

/** 구역의 최상위 표와 제목 줄 후보 */
export function topTables(xml: string): TopTable[] {
  return scanSectionXml(xml, 0).tables.filter((t) => t.topLevel).map((t) => {
    const open = xml.slice(t.start, xml.indexOf('>', t.start) + 1);
    const rows = t.rows;
    const first = rows[0] ?? [];
    const head = first.map((c) => c.paragraphs.map((p) => p.text).join(' ').replace(/\s+/g, ' ').trim());
    // 첫 줄이 머리 칸 꼴일 때만: 이미 제목 칸으로 표시된 줄이 있으면 그 줄들, 아니면 첫 줄(세로로 합친 머리 칸이 있으면 그 칸이 걸친 줄까지)
    // 셋 넘게·표 절반 넘게 표시된 것은 머리가 아니다 (법령 별표: 23줄 가운데 16줄이 제목 칸이고 첫 줄은 별표 제목)
    const marked = t.rowRanges.map((r) => /<hp:tc\b[^>]*\sheader="1"/.test(cellTags(xml, r.start, r.end).map((c) => xml.slice(c, xml.indexOf('>', c) + 1)).join('')));
    let headRows = 0;
    if (rows.length >= 3 && head.filter((h) => !h).length <= (head.length >= 3 ? 1 : 0) && head.filter(Boolean).every(headLike)) {
      if (marked[0]) while (headRows < marked.length && marked[headRows]) headRows++;
      else headRows = Math.max(1, ...first.map((c) => c.rowSpan || 1));
    }
    if (headRows > 3 || headRows * 2 > rows.length) headRows = 0;
    const headCells = t.rowRanges.slice(0, headRows).flatMap((r) => cellTags(xml, r.start, r.end));
    const repeats = attr(open, 'repeatHeader') === '1' && !!headRows && headCells.every((c) => attr(xml.slice(c, xml.indexOf('>', c) + 1), 'header') === '1');
    return { start: t.start, head, headRows, repeats, noSplit: attr(open, 'pageBreak') === 'NONE', headCells };
  });
}

/** 줄(hp:tr) 안 자기 칸의 여는 태그 위치 (칸 속 표의 칸은 빼고) */
function cellTags(xml: string, start: number, end: number): number[] {
  const out: number[] = [];
  let nested = 0;
  for (const m of xml.slice(start, end).matchAll(/<hp:tbl[\s>]|<\/hp:tbl>|<hp:tc[\s>]/g)) {
    if (m[0] === '</hp:tbl>') nested--;
    else if (m[0].startsWith('<hp:tbl')) nested++;
    else if (nested === 0) out.push(start + m.index!);
  }
  return out;
}

/** 여는 태그들(위치)의 속성을 바꾼 XML */
export function editTags(xml: string, edits: Array<{ at: number; set: Record<string, string> }>): string {
  let out = '';
  let last = 0;
  for (const e of [...edits].sort((a, b) => a.at - b.at)) {
    const close = xml.indexOf('>', e.at) + 1;
    let tag = xml.slice(e.at, close);
    for (const [k, v] of Object.entries(e.set)) tag = setAttr(tag, k, v);
    out += xml.slice(last, e.at) + tag;
    last = close;
  }
  return out + xml.slice(last);
}

/** 범위들을 지운 XML */
export function cutRanges(xml: string, ranges: Array<{ start: number; end: number }>): string {
  let out = '';
  let last = 0;
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    out += xml.slice(last, r.start);
    last = r.end;
  }
  return out + xml.slice(last);
}

export const stripLinesegs = (xml: string) => xml.replace(LINESEG, '');

/** 본문 위·아래 여백 (pt, 머리말·꼬리말 자리 포함). 쪽 높이는 조판 결과에서 */
export function pageMargins(xml: string): { top: number; bottom: number } | null {
  const at = xml.indexOf('<hp:pagePr');
  const mg = at < 0 ? undefined : /<hp:margin\b[^>]*\/?>/.exec(xml.slice(at))?.[0];
  if (!mg) return null;
  const n = (k: string) => Number(attr(mg, k) ?? 0) / 100;
  return { top: n('top') + n('header'), bottom: n('bottom') + n('footer') };
}

export interface ShapeChange {
  keepWithNext?: boolean;
  /** 문단 앞에서 쪽 나눔 */
  pageBreakBefore?: boolean;
  /** 줄 간격(%)을 이만큼 줄인다 (비율 줄 간격만, 100% 아래로는 안 내림) */
  lineDown?: number;
  /** 줄 간격(%)을 이 값으로 (더 클 때만, 빈 줄용) */
  lineTo?: number;
  /** lineTo 를 100% 아래까지 (빈 줄만: 글이 없어 겹쳐도 보이지 않는다) */
  tight?: boolean;
  /** 문단 위·아래 간격을 반으로 */
  halveSpacing?: boolean;
}

interface ShapeInfo {
  xml: string;
  percent?: number;
  keepWithNext: boolean;
  pageBreakBefore: boolean;
  outline: boolean;
  /** 개요 수준(0부터). 개요 문단이 아니면 undefined */
  level?: number;
  /** 문단 위·아래 간격 값들 (바뀌었는지 견주는 데만) */
  gap: string;
}

const idOf = (x: string) => attr(x.slice(0, x.indexOf('>') + 1), 'id');

function shapeInfo(x: string): ShapeInfo {
  const ls = /<hh:lineSpacing\b[^>]*>/.exec(x)?.[0];
  const bs = /<hh:breakSetting\b[^>]*>/.exec(x)?.[0] ?? '';
  return {
    xml: x,
    percent: ls && attr(ls, 'type') === 'PERCENT' ? Number(attr(ls, 'value')) : undefined,
    keepWithNext: attr(bs, 'keepWithNext') === '1',
    pageBreakBefore: attr(bs, 'pageBreakBefore') === '1',
    outline: /<hh:heading\b[^>]*\stype="OUTLINE"/.test(x),
    level: (() => { const h = /<hh:heading\b[^>]*\stype="OUTLINE"[^>]*>/.exec(x)?.[0]; const v = h ? Number(attr(h, 'level')) : NaN; return Number.isFinite(v) ? v : undefined; })(),
    gap: [...x.matchAll(/<hc:(?:prev|next)\b[^>]*\svalue="([^"]*)"/g)].map((m) => m[1]).join(','),
  };
}

/** header.xml 의 문단 모양: 고친 복제본을 더해 새 id 를 준다 (같은 원본·같은 고침이면 같은 id, 복제본을 다시 고칠 수도 있다) */
export class ParaShapes {
  private shapes = new Map<string, ShapeInfo>();
  private added: string[] = [];
  private made = new Map<string, string>();
  private next: number;

  constructor(private header: string) {
    // 내용 없이 닫힌 문단 모양(<hh:paraPr …/>)은 먼저 걸러 다음 모양과 한 덩어리로 읽지 않는다 (고치지도 않는다)
    for (const m of header.matchAll(/<hh:paraPr\b[^>]*\/>|<hh:paraPr\b[^>]*>[\s\S]*?<\/hh:paraPr>/g)) {
      if (m[0].endsWith('/>')) continue;
      const id = idOf(m[0]);
      if (id != null) this.shapes.set(id, shapeInfo(m[0]));
    }
    this.next = Math.max(-1, ...[...this.shapes.keys()].map(Number).filter(Number.isFinite)) + 1;
  }

  /** 되돌릴 자리 (해 본 고침이 쪽을 줄이지 못하면 그 뒤 복제본을 버린다) */
  mark(): number {
    return this.added.length;
  }

  reset(mark: number): void {
    const drop = new Set(this.added.splice(mark).map(idOf));
    for (const id of drop) if (id != null) this.shapes.delete(id);
    for (const [k, v] of this.made) if (drop.has(v)) this.made.delete(k);
    this.next -= drop.size;
  }

  info(id: string): ShapeInfo | undefined {
    return this.shapes.get(id);
  }

  /** 고친 문단 모양 id. 고칠 것이 없으면(비율 줄 간격이 아님·이미 그 값) null */
  derive(id: string, change: ShapeChange): string | null {
    const base = this.shapes.get(id);
    if (!base) return null;
    const key = `${id}|${change.keepWithNext ? 1 : 0}|${change.pageBreakBefore ? 1 : 0}|${change.lineDown ?? 0}|${change.lineTo ?? 0}|${change.tight ? 1 : 0}|${change.halveSpacing ? 1 : 0}`;
    const hit = this.made.get(key);
    if (hit) return hit;
    let x = base.xml;
    let changed = false;
    if (change.keepWithNext && !base.keepWithNext) {
      changed = true;
      if (/<hh:breakSetting\b/.test(x)) x = x.replace(/<hh:breakSetting\b[^>]*>/, (t) => setAttr(t, 'keepWithNext', '1'));
      else {
        const bs = '<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="1" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>';
        // OWPML 차례: align, heading, breakSetting
        const after = /<hh:heading\b[^>]*\/>/.exec(x) ?? /<hh:align\b[^>]*\/>/.exec(x);
        x = after ? x.slice(0, after.index + after[0].length) + bs + x.slice(after.index + after[0].length) : x.replace(/^(<hh:paraPr\b[^>]*>)/, `$1${bs}`);
      }
    }
    if (change.pageBreakBefore && !base.pageBreakBefore && /<hh:breakSetting\b/.test(x)) {
      changed = true;
      x = x.replace(/<hh:breakSetting\b[^>]*>/, (t) => setAttr(t, 'pageBreakBefore', '1'));
    }
    const floor = change.tight && change.lineTo ? 50 : 100;
    if ((change.lineDown || change.lineTo) && base.percent != null && base.percent > floor) {
      const to = change.lineTo ? Math.min(base.percent, Math.max(floor, change.lineTo)) : Math.max(100, base.percent - change.lineDown!);
      if (to !== base.percent) {
        changed = true;
        x = x.replace(/<hh:lineSpacing\b[^>]*>/g, (t) => (attr(t, 'type') === 'PERCENT' ? setAttr(t, 'value', String(to)) : t));
      }
    }
    if (change.halveSpacing) {
      x = x.replace(/<hc:(prev|next)\b[^>]*>/g, (t) => {
        const v = Number(attr(t, 'value') ?? 0);
        if (v <= 0) return t;
        changed = true;
        return setAttr(t, 'value', String(Math.round(v / 2)));
      });
    }
    if (!changed) return null;
    const nid = String(this.next++);
    x = x.replace(/^<hh:paraPr\b[^>]*>/, (t) => setAttr(t, 'id', nid));
    this.added.push(x);
    this.shapes.set(nid, shapeInfo(x));
    this.made.set(key, nid);
    return nid;
  }

  /** 복제본을 더한 header.xml (더한 것이 없으면 받은 그대로) */
  output(): string {
    if (!this.added.length) return this.header;
    const end = this.header.indexOf('</hh:paraProperties>');
    if (end < 0) throw new Error('문서 머리 정보에서 문단 모양 목록을 찾지 못했습니다. 한글에서 다시 저장한 뒤 해 보세요.');
    const out = this.header.slice(0, end) + this.added.join('') + this.header.slice(end);
    const count = (out.match(/<hh:paraPr\b/g) ?? []).length;
    return out.replace(/<hh:paraProperties\b[^>]*>/, (t) => setAttr(t, 'itemCnt', String(count)));
  }
}

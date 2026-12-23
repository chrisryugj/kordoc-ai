/** 서식 읽기용 HWPX 얇은 파서 — 용지·여백, 글자 모양(charPr)·문단 모양(paraPr), 문단별 글·모양, 표, 쪽 번호
 *
 * kordoc parse 는 글과 구조만 주고 글꼴·크기·들여쓰기는 버린다. 서식을 재려면 header.xml 과 section*.xml 을 직접 읽는다.
 * 단위: 길이는 HWPUNIT(1mm = 7200/25.4), 글자 크기는 pt.
 */

import JSZip from 'jszip';
import { DOMParser, type Element, type Node } from '@xmldom/xmldom';
import { isMainThread } from 'node:worker_threads';
import { DOM_WORKER_XML_BYTES, entryText, zipXmlBytes } from '../files/zip-read.js';
import { localOf, xmlKids, xmlRoot, type XmlKid } from '../files/xml-kids.js';
import { registerJob, runJob } from '../../infra/worker.js';

export const HWPUNIT_PER_MM = 7200 / 25.4;

export interface CharShape {
  pt: number;
  font: string;
  bold: boolean;
  /** 글꼴 갈래 (fontface typeInfo familyType) — 명조·고딕 가르기 */
  family?: string;
}

export interface ParaShape {
  align: string;
  left: number;
  indent: number;
  /** PERCENT 일 때만 퍼센트 값 */
  lineSpacing?: number;
}

export interface Para {
  text: string;
  paraPr: ParaShape;
  /** 글자 수로 가중한 대표 글자 모양 (부호를 뺀 내용 기준은 extract 가 runs 로 다시 잰다) */
  runs: Array<{ shape: CharShape; text: string }>;
  /** 0 = 본문, 1 이상 = 표 안 (중첩 깊이) */
  tableDepth: number;
  /** 표 안이면 그 표 번호 (doc.tables 의 index) */
  table?: number;
  /** 표 안이면 칸 자리 */
  cell?: { row: number; col: number };
  /** 쪽 나눔·구역으로만 센 쪽 번호(0부터, 자동 줄넘김 쪽은 모른다) */
  page: number;
}

export interface TableInfo {
  index: number;
  rows: number;
  cols: number;
  tableDepth: number;
  /** 본문 문단 순서에서 이 표 앞에 나온 본문 글 문단 수 */
  bodyParasBefore: number;
  cells: Array<{ row: number; col: number; text: string; fill?: string; borderFill?: string }>;
}

export interface HwpxDoc {
  page: { width: number; height: number; landscape: boolean };
  margins: { top: number; bottom: number; left: number; right: number; header: number; footer: number };
  paras: Para[];
  tables: TableInfo[];
  pageNumbers: boolean;
  /** borderFill id → 채움색 */
  fills: Map<string, string>;
}

const childEls = (n: Node | null | undefined): Element[] => {
  const out: Element[] = [];
  for (let c = n?.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) out.push(c as Element);
  return out;
};
const local = (e: Element) => e.localName ?? e.nodeName.replace(/^.*:/, '');
const kids = (e: Element, name: string) => childEls(e).filter((c) => local(c) === name);
const kid = (e: Element | undefined, name: string) => (e ? kids(e, name)[0] : undefined);
const num = (v: string | null | undefined, d = 0) => (v == null || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

function* descendants(e: Element, name: string): Generator<Element> {
  for (const c of childEls(e)) {
    if (local(c) === name) yield c;
    yield* descendants(c, name);
  }
}

/** hh:margin — 새 형식(hc:left 자식, hp:switch 의 default 가 HWPUNIT)과 옛 형식(속성) 둘 다 */
function readParaShape(pp: Element): ParaShape {
  const align = kid(pp, 'align')?.getAttribute('horizontal') ?? 'JUSTIFY';
  let holder: Element = pp;
  const sw = kid(pp, 'switch');
  if (sw) holder = kid(sw, 'default') ?? kid(sw, 'case') ?? pp;
  const margin = kid(holder, 'margin') ?? kid(pp, 'margin');
  const line = kid(holder, 'lineSpacing') ?? kid(pp, 'lineSpacing');
  let left = 0;
  let indent = 0;
  if (margin) {
    const l = kid(margin, 'left');
    const i = kid(margin, 'intent') ?? kid(margin, 'indent');
    left = l ? num(l.getAttribute('value')) : num(margin.getAttribute('left'));
    indent = i ? num(i.getAttribute('value')) : num(margin.getAttribute('indent') ?? margin.getAttribute('intent'));
  }
  const type = line?.getAttribute('type') ?? 'PERCENT';
  return { align, left, indent, ...(line && type === 'PERCENT' ? { lineSpacing: num(line.getAttribute('value'), 160) } : {}) };
}

function readHeader(xml: string) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const root = doc.documentElement as unknown as Element;
  const fonts = new Map<string, { face: string; family?: string }>();
  for (const ff of descendants(root, 'fontface')) {
    if (ff.getAttribute('lang') !== 'HANGUL') continue;
    for (const f of kids(ff, 'font')) fonts.set(f.getAttribute('id') ?? '', { face: f.getAttribute('face') ?? '', family: kid(f, 'typeInfo')?.getAttribute('familyType') ?? undefined });
  }
  const chars = new Map<string, CharShape>();
  for (const cp of descendants(root, 'charPr')) {
    const ref = kid(cp, 'fontRef')?.getAttribute('hangul') ?? '0';
    const f = fonts.get(ref);
    chars.set(cp.getAttribute('id') ?? '', { pt: num(cp.getAttribute('height'), 1000) / 100, font: f?.face ?? '', bold: !!kid(cp, 'bold'), ...(f?.family ? { family: f.family } : {}) });
  }
  const paras = new Map<string, ParaShape>();
  for (const pp of descendants(root, 'paraPr')) paras.set(pp.getAttribute('id') ?? '', readParaShape(pp));
  const fills = new Map<string, string>();
  for (const bf of descendants(root, 'borderFill')) {
    const brush = [...descendants(bf, 'winBrush')][0];
    const c = brush?.getAttribute('faceColor');
    if (c && c !== 'none' && !/^#?FFFFFF$/i.test(c)) fills.set(bf.getAttribute('id') ?? '', c.toUpperCase());
  }
  return { chars, paras, fills };
}

/** big: 이 글자 수를 넘는 요소는 통째로 DOM 으로 세우지 않고 자식 묶음 단위로 세운다 (시험이 작게 바꿔 그 길을 돌린다) */
export const READ_TUNING = { big: 256 * 1024 };

/** 구역 글 속의 큰 요소: 범위만 들고 있다가 속성은 여는 태그만, 자식은 묶음 단위로 DOM 으로 세운다.
 *  구역을 통째로 세우면 힙이 XML 의 약 32배라 2만 행 표 문서(XML 66MB)의 서식을 읽는 작업자가 3.6GB 를 썼다 */
interface Lazy {
  k: XmlKid;
  sec: { xml: string; parse(frag: string): Element };
  open?: Element;
}
/** 구역을 걷는 노드: DOM 요소이거나 아직 세우지 않은 큰 요소 */
type N = Element | Lazy;
const isEl = (n: N): n is Element => (n as Element).nodeType === 1;
const nameOf = (n: N) => (isEl(n) ? local(n) : localOf(n.k.name));
const attr = (n: N | undefined, name: string): string | null => {
  if (!n) return null;
  if (isEl(n)) return n.getAttribute(name);
  const { k, sec } = n;
  n.open ??= childEls(sec.parse(k.openEnd === k.end ? sec.xml.slice(k.start, k.end) : `${sec.xml.slice(k.start, k.openEnd - 1)}/>`))[0];
  return n.open.getAttribute(name);
};
/** 통째로 DOM 으로 (글·쪽 설정·컨트롤처럼 속을 한 번에 봐야 하는 요소) */
const whole = (n: N): Element => (isEl(n) ? n : childEls(n.sec.parse(n.sec.xml.slice(n.k.start, n.k.end)))[0]);

function* lazyEls(n: Lazy): Generator<N> {
  const { xml, parse } = n.sec;
  let held = '';
  for (const c of xmlKids(xml, n.k.openEnd, n.k.closeStart)) {
    if (!c.name) continue;
    // 이름공간을 새로 선언하는 요소는 크더라도 통째로 세운다(자식만 따로 세우면 그 선언을 못 봐 xmldom 이 NamespaceError 로 던진다. 나누기와 같다)
    if (c.end - c.start > READ_TUNING.big && !/\sxmlns[:=]/.test(xml.slice(c.start, c.openEnd))) {
      if (held) yield* childEls(parse(held));
      held = '';
      yield { k: c, sec: n.sec };
      continue;
    }
    held += xml.slice(c.start, c.end);
    if (held.length > READ_TUNING.big) {
      yield* childEls(parse(held));
      held = '';
    }
  }
  if (held) yield* childEls(parse(held));
}
const nEls = (n: N): Iterable<N> => (isEl(n) ? childEls(n) : lazyEls(n));
function* lazyKids(n: Lazy, name: string): Generator<N> {
  for (const c of lazyEls(n)) if (nameOf(c) === name) yield c;
}
const nKids = (n: N, name: string): Iterable<N> => (isEl(n) ? kids(n, name) : lazyKids(n, name));
const nKid = (n: N, name: string): N | undefined => {
  for (const c of nKids(n, name)) return c;
  return undefined;
};
function* nDescendants(n: N, name: string): Generator<N> {
  if (isEl(n)) { yield* descendants(n, name); return; }
  for (const c of lazyEls(n)) {
    if (nameOf(c) === name) yield c;
    yield* nDescendants(c, name);
  }
}

/** 문단 글 — hp:t 안의 탭은 공백 하나로 */
function runText(t: Element): string {
  let s = '';
  for (let c = t.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 3) s += c.nodeValue ?? '';
    else if (c.nodeType === 1 && local(c as Element) === 'tab') s += ' ';
  }
  return s;
}

registerJob('hwpx-style-read', ({ bytes }: { bytes: Uint8Array }) => readHere(bytes));

/** 큰 문서(풀린 XML 8MB~)는 작업자 스레드에서 읽는다: 구역을 통째로 DOM 으로 세워 엔진 스레드에서 하면 2만 행 표 문서(XML 66MB)를
 *  견본으로 고르거나 우리 서식으로 맞출 때 엔진이 4.2초 멈추고 RSS 4.0GB 가 끝난 뒤에도 남았다. 이미 작업자 안이면(기관 문서 모음 읽기) 그 자리에서 */
export function readHwpx(bytes: Uint8Array | ArrayBuffer, signal?: AbortSignal): Promise<HwpxDoc> {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!isMainThread || zipXmlBytes(u8) < DOM_WORKER_XML_BYTES) return readHere(bytes);
  return runJob<HwpxDoc>('hwpx-style-read', { bytes: u8 }, { signal }).result;
}

async function readHere(bytes: Uint8Array | ArrayBuffer): Promise<HwpxDoc> {
  const zip = await JSZip.loadAsync(bytes);
  const headerFile = zip.file('Contents/header.xml');
  if (!headerFile) throw new Error('HWPX 구조가 아닙니다. 한글에서 HWPX로 다시 저장해 넣으세요.');
  // 받은 문서 항목은 크기 상한을 세며 푼다 (files/zip-read)
  const { chars, paras: paraShapes, fills } = readHeader((await entryText(zip, headerFile))!);
  const sections = Object.keys(zip.files).filter((n) => /^Contents\/section\d+\.xml$/.test(n)).sort((a, b) => num(/\d+/.exec(a)?.[0]) - num(/\d+/.exec(b)?.[0]));
  const fallbackChar: CharShape = { pt: 10, font: '', bold: false };
  const fallbackPara: ParaShape = { align: 'JUSTIFY', left: 0, indent: 0 };
  const out: HwpxDoc = {
    page: { width: 59528, height: 84188, landscape: false },
    margins: { top: 5668, bottom: 4252, left: 8504, right: 8504, header: 4252, footer: 4252 },
    paras: [], tables: [], pageNumbers: false, fills,
  };
  let gotPage = false;
  let bodyCount = 0;
  let page = 0;

  const walkPara = (p: N, tableDepth: number, table?: number, cell?: Para['cell']) => {
    if (tableDepth === 0 && attr(p, 'pageBreak') === '1' && out.paras.length) page++;
    const runs: Para['runs'] = [];
    for (const run of nKids(p, 'run')) {
      const shape = chars.get(attr(run, 'charPrIDRef') ?? '') ?? fallbackChar;
      for (const c of nEls(run)) {
        const name = nameOf(c);
        if (name === 't') runs.push({ shape, text: runText(whole(c)) });
        else if (name === 'tbl') walkTable(c, tableDepth + 1);
        // 글상자(그리기 개체 안 글) — 제목 상자·목차가 여기 있을 때가 많다. 본문 밖(표 안과 같은 깊이)으로 읽는다
        else if (name !== 'secPr' && name !== 'ctrl') {
          for (const dt of nDescendants(c, 'drawText')) for (const sub of nKids(dt, 'subList')) for (const p2 of nKids(sub, 'p')) walkPara(p2, tableDepth + 1);
        }
        else if (name === 'secPr' && !gotPage) readSecPr(whole(c));
        else if (name === 'ctrl') {
          for (const cc of childEls(whole(c))) {
            const n = local(cc);
            if (n === 'pageNum') out.pageNumbers = true;
            if (n === 'header' || n === 'footer') {
              for (const an of descendants(cc, 'autoNum')) if (an.getAttribute('numType') === 'PAGE') out.pageNumbers = true;
              for (const _ of descendants(cc, 'pageNum')) out.pageNumbers = true;
            }
          }
        }
      }
    }
    const text = runs.map((r) => r.text).join('');
    const para: Para = { text, paraPr: paraShapes.get(attr(p, 'paraPrIDRef') ?? '') ?? fallbackPara, runs, tableDepth, page, ...(table !== undefined ? { table } : {}), ...(cell ? { cell } : {}) };
    out.paras.push(para);
    if (tableDepth === 0 && text.trim()) bodyCount++;
  };

  const walkTable = (tbl: N, tableDepth: number) => {
    const index = out.tables.length;
    const info: TableInfo = { index, rows: num(attr(tbl, 'rowCnt'), 1), cols: num(attr(tbl, 'colCnt'), 1), tableDepth, bodyParasBefore: bodyCount, cells: [] };
    out.tables.push(info);
    for (const tr of nKids(tbl, 'tr')) {
      for (const tc of nKids(tr, 'tc')) {
        const addr = nKid(tc, 'cellAddr');
        const row = num(attr(addr, 'rowAddr'));
        const col = num(attr(addr, 'colAddr'));
        const start = out.paras.length;
        for (const sub of nKids(tc, 'subList')) for (const p of nKids(sub, 'p')) walkPara(p, tableDepth, index, { row, col });
        const text = out.paras.slice(start).filter((x) => x.table === index).map((x) => x.text).join('\n').trim();
        const bf = attr(tc, 'borderFillIDRef') ?? undefined;
        info.cells.push({ row, col, text, ...(bf ? { borderFill: bf } : {}), ...(bf && fills.get(bf) ? { fill: fills.get(bf) } : {}) });
      }
    }
  };

  const readSecPr = (sec: Element) => {
    const pp = kid(sec, 'pagePr');
    if (!pp) return;
    gotPage = true;
    const w = num(pp.getAttribute('width'), 59528);
    const h = num(pp.getAttribute('height'), 84188);
    // 한컴 규약: 세로 문서는 WIDELY, 가로 문서는 NARROWLY (폭·높이는 방향과 무관하게 용지 실치수)
    out.page = { width: w, height: h, landscape: pp.getAttribute('landscape') === 'NARROWLY' };
    const m = kid(pp, 'margin');
    if (m) out.margins = { top: num(m.getAttribute('top')), bottom: num(m.getAttribute('bottom')), left: num(m.getAttribute('left')), right: num(m.getAttribute('right')), header: num(m.getAttribute('header')), footer: num(m.getAttribute('footer')) };
  };

  for (const [i, name] of sections.entries()) {
    if (i > 0) page++;
    // 구역은 통째로 세우지 않는다: 뿌리 바로 아래 요소를 묶음 단위로, 큰 요소는 다시 그 자식 단위로 (이름공간 선언이 같게 구역 뿌리로 감싸 세운다)
    const xml = (await entryText(zip, name))!;
    const root = xmlRoot(xml);
    const open = root.openEnd === root.end ? `${xml.slice(root.start, root.end - 2)}>` : xml.slice(root.start, root.openEnd);
    const parser = new DOMParser();
    const parse = (frag: string) => parser.parseFromString(`${open}${frag}</${root.name}>`, 'text/xml').documentElement as unknown as Element;
    for (const p of lazyKids({ k: root, sec: { xml, parse } }, 'p')) walkPara(p, 0);
  }
  return out;
}

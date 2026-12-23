/** 쪽 맞춤 다듬기 (page_fit): 결재 전에 손으로 하던 쪽 맞춤을 사본으로 고친다. 원본은 그대로
 *
 * 1. 넘친 한두 줄: 구역 끝(또는 쪽 나누기 앞) 쪽에 몇 줄만 넘어갔으면 그 덩어리 문단의 줄 간격을 5%p·10%p 차례로 줄여
 *    쪽이 줄어드는 첫 단계만 쓴다. 넘친 쪽에 빈 줄만 있으면 그 빈 문단을 지운다. 여백·자간은 바꾸지 않는다.
 * 2. 쪽 끝 제목: 쪽 마지막에 제목만 남고 내용은 다음 쪽이면 그 제목(과 뒤 빈 줄)에 「다음 문단과 함께」.
 * 3. 표 제목 줄: 쪽을 넘는 표의 머리 줄을 제목 칸으로 표시하고 「제목 줄 자동 반복」.
 *
 * 쪽은 kordoc 조판으로 잰다. 문단 모양을 바꾸면 줄 배치 정보(linesegarray)를 지워야 하는데, 한컴 PDF 짝 197문서 실측에서
 * 지운 뒤 다시 잰 쪽 수가 한컴과 같은 문서는 kordoc 187·rhwp 159 였다(지우기 전 kordoc 187·rhwp 185). 계획: .claude/plans/page-fit.md
 */

import { readFile, rm, stat } from 'node:fs/promises';
import JSZip from 'jszip';
import { hwpToHwpx, renderDocumentToScene } from 'kordoc';
import type { PageFitChange, PageFitFinding, PageFitResult, PageFitScan } from '../../types/rpc-contract.js';
import { sendProgress } from '../../infra/progress.js';
import { registerJob, runJob } from '../../infra/worker.js';
import { formatOf } from '../files/format.js';
import { rememberWritten, sameAsLastWritten } from '../files/backup.js';
import { atomicWriteFile } from '../files/io.js';
import { entryBytes, entryText } from '../files/zip-read.js';
import { withVersionXml } from '../merge/hwpx-merge.js';
import { outputFile, stemOf } from '../output/index.js';
import { outOfNumber } from '../redact/cut.js';
import { ParaShapes, cutRanges, editTags, pageMargins, stripLinesegs, topParas, topTables, type ShapeChange, type TopPara } from './hwpx.js';

/** 이보다 긴 문서는 다듬지 않는다 (해 볼 때마다 문서 전체를 다시 조판한다) */
const MAX_PAGES = 200;
/** 조판 전에 거르는 글자 수: 쪽마다 이만큼(빽빽한 표 수준) 들어도 MAX_PAGES 를 넘는 문서. 조판 한 번이 수 초라 미리 본다 */
const DENSE_CHARS_PER_PAGE = 3000;
/** 조판 전에 거르는 문단(칸 안 문단 포함)·표 칸 수. 한컴 PDF 짝 1,552문서 가운데 200쪽 이하에서 가장 많은 문서가 문단 19,994·칸 19,438(67쪽)이라
 *  그 2.5배 (쪽당 문단·칸이 가장 빽빽한 문서는 쪽당 580개 꼴이라 쪽 수로는 못 거른다. 이 상한은 조판 메모리 몫) */
const MAX_PARTS = 50_000;
const countOf = (s: string, re: RegExp) => { let n = 0; for (const _ of s.matchAll(re)) n++; return n; };
const TOO_LONG = `문서가 ${MAX_PAGES}쪽보다 길어 쪽 다듬기를 하지 않았습니다. 한글에서 줄 간격이나 문단 모양으로 맞추세요.`;
const TOO_BIG = `문서의 문단이나 표 칸이 ${MAX_PARTS.toLocaleString('ko-KR')}개를 넘어 쪽 다듬기를 하지 않았습니다. 한글에서 줄 간격이나 문단 모양으로 맞추세요.`;
/** 넘친 쪽: 본문 높이의 이만큼까지만 찬 쪽 (몇 줄) */
const SPILL_RATIO = 0.15;
/** 줄 간격을 줄여 보는 단계 (글 문단·빈 줄). 쪽이 줄어드는 첫 단계만 쓴다.
 *  표 칸은 건드리지 않는다: 한글은 칸 높이를 저장한 높이 아래로 줄이지 않아 칸 줄 간격을 줄여도 쪽이 줄지 않는다 */
interface Step { body: ShapeChange; blank: ShapeChange }
const STEPS: Step[] = [
  { body: { lineDown: 5 }, blank: { lineDown: 5 } },
  { body: { lineDown: 10 }, blank: { lineDown: 10 } },
  { body: { lineDown: 10 }, blank: { lineTo: 100 } },
  { body: { lineDown: 10, halveSpacing: true }, blank: { lineTo: 100, halveSpacing: true } },
  // 마지막: 빈 줄을 60% 까지 (끝에 넘어간 작은 표처럼 글 줄 간격으로는 못 당기던 경우. 빈 줄은 글이 없어 보기에는 거의 같다)
  { body: { lineDown: 10, halveSpacing: true }, blank: { lineTo: 60, tight: true, halveSpacing: true } },
];
/** 잴 때 최상위 문단·표에 붙이는 차례 번호 (조판 결과의 sourceId 로 XML 자리를 찾는다) */
const PID = 3_000_000_000;
const TID = 3_500_000_000;

/** 줄 간격 몇 %p·빈 줄로 줄 수 있는 쪽 수의 상한. 이보다 많이 줄었다고 나오면 조판이 틀린 것으로 보고 쓰지 않는다 */
const plausible = (before: number, after: number) => after < before && after >= before - Math.max(1, Math.ceil(before * 0.15));

const OLD_HWP = '예전 판(HWP 3) 문서는 쪽 다듬기를 하지 못합니다. 한글에서 HWPX로 저장한 뒤 다시 하세요.';
const LOCKED = '암호가 걸렸거나 배포용으로 저장한 문서는 쪽 다듬기를 하지 못합니다. 한글에서 암호를 풀거나 일반 문서로 저장한 뒤 다시 하세요.';
const UNSURE = '이 문서는 앱의 쪽 계산이 한글과 달라 쪽 다듬기를 하지 않았습니다. 한글에서 줄 간격이나 문단 모양으로 맞추세요.';

interface Work {
  zip: JSZip;
  names: string[];
  orig: string[];
  xml: string[];
  shapes: ParaShapes;
  touched: Set<number>;
}

interface Frag { page: number; top: number; bottom: number }
interface Item { s: number; para: TopPara; frags: Frag[]; first: number; last: number }
interface Layout {
  pages: number;
  heights: number[];
  /** 자리를 아는 최상위 문단 (문서 차례) */
  items: Item[];
  /** 구역마다 최상위 문단 */
  paras: TopPara[][];
  /** `${구역}:${표 여는 태그 위치}` → 조각 */
  tables: Map<string, Frag[]>;
  /** 쪽마다 그려진 것(문단에 딸리지 않은 그림·도형까지)의 맨 아래 (pt, 아무것도 없으면 0) */
  fill: number[];
}

const isOle = (b: Uint8Array) => b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
const sectionNo = (n: string) => Number(/section(\d+)\.xml$/i.exec(n)?.[1] ?? 0);

async function open(bytes: Uint8Array): Promise<{ w: Work; hwpx: Uint8Array }> {
  let hwpx = bytes;
  if (Buffer.from(bytes.subarray(0, 17)).toString('latin1') === 'HWP Document File') throw new Error(OLD_HWP);
  if (isOle(bytes)) {
    try { hwpx = await hwpToHwpx(bytes); } catch { throw new Error('HWP 문서를 HWPX로 바꾸지 못해 쪽 다듬기를 하지 못했습니다. 한글에서 HWPX로 저장한 뒤 다시 하세요.'); }
  }
  const zip = await JSZip.loadAsync(hwpx);
  keepCompression(zip);
  const names = Object.keys(zip.files).filter((n) => /^Contents\/section\d+\.xml$/i.test(n)).sort((a, b) => sectionNo(a) - sectionNo(b));
  const header = await entryText(zip, 'Contents/header.xml');
  const orig = await Promise.all(names.map(async (n) => (await entryText(zip, n)) ?? ''));
  if (!header || !orig.length || !orig.some((x) => x.includes('<hp:p'))) {
    // 암호·배포용 문서는 본문이 암호문이라 다시 저장해도 같다
    if (/<odf:encryption-data\b/.test((await entryText(zip, 'META-INF/manifest.xml')) ?? '')) throw new Error(LOCKED);
    throw new Error('한글 문서의 본문을 읽지 못했습니다. 한글에서 다시 저장한 뒤 해 보세요.');
  }
  return { w: { zip, names, orig, xml: [...orig], shapes: new ParaShapes(header), touched: new Set() }, hwpx };
}

/** 항목마다 원래 압축 방식을 그대로 둔다: JSZip 은 묶을 때 압축 방식이 원래와 같아야 압축된 바이트를 다시 쓴다.
 *  전체를 DEFLATE 로 묶으면 압축 없이 든 사진(STORE)을 잴 때마다 다시 압축했다(사진 57MB 보도자료: 점검 4.9초 중 조판 0.9초) */
function keepCompression(zip: JSZip): void {
  for (const f of Object.values(zip.files)) {
    const magic = (f as unknown as { _data?: { compression?: { magic?: string } } })._data?.compression?.magic;
    if (magic === '\x00\x00') (f as unknown as { options: { compression?: string } }).options.compression = 'STORE';
  }
}

async function pack(zip: JSZip, level: number): Promise<Uint8Array> {
  // HWPX 규칙: mimetype 은 압축 없이
  const mime = await entryBytes(zip, 'mimetype');
  if (mime) zip.file('mimetype', mime, { compression: 'STORE' });
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level } });
}

/** 지금 상태를 줄 배치 정보 없이 다시 조판해 문단·표마다 쪽 자리를 잰다 */
/** keepLines: 줄 배치 정보를 지우지 않고 잰다(한글이 저장한 쪽 그대로) */
async function measure(w: Work, keepLines = false): Promise<Layout> {
  const where = new Map<string, [number, number]>();
  const tableKey = new Map<string, string>();
  const paras: TopPara[][] = [];
  let pn = 0;
  let tn = 0;
  w.xml.forEach((xml, s) => {
    const list = topParas(xml);
    paras.push(list);
    const edits: Array<{ at: number; set: Record<string, string> }> = [];
    for (const p of list) {
      const id = String(PID + pn++);
      where.set(id, [s, p.index]);
      edits.push({ at: p.start, set: { id } });
      for (const t of p.tables) {
        const tid = String(TID + tn++);
        tableKey.set(tid, `${s}:${t}`);
        edits.push({ at: t, set: { id: tid } });
      }
    }
    w.zip.file(w.names[s], keepLines ? editTags(xml, edits) : stripLinesegs(editTags(xml, edits)));
  });
  w.zip.file('Contents/header.xml', w.shapes.output());
  // 장면만 쓴다: 쪽 SVG 는 1쪽만 만들게 해 문서 전체의 SVG 글(큰 문서는 수 MB)을 만들지 않는다 (장면은 같다)
  const { scene } = await renderDocumentToScene(Buffer.from(await pack(w.zip, 1)), { pages: [1] });

  const byPara = new Map<string, Frag[]>();
  const tables = new Map<string, Frag[]>();
  // 쪽 채움은 그 쪽의 모든 개체로 (문단에 딸리지 않은 쪽 크기 그림이 든 쪽을 "거의 빈 쪽"으로 잘못 봤다). 머리말·꼬리말 자리는 빼고
  const fill = scene.pages.map(() => 0);
  const margins = w.xml.map((x) => pageMargins(x));
  const m = margins.find(Boolean);
  for (const g of scene.regions) {
    for (const b of g.regions) {
      const h = scene.pages[b.page - 1]?.height ?? 0;
      if (m && (b.y >= h - m.bottom || b.y + b.height <= m.top)) continue;
      fill[b.page - 1] = Math.max(fill[b.page - 1] ?? 0, b.y + b.height);
    }
  }
  for (const g of scene.regions) {
    if (g.parentId || !g.sourceId) continue;
    const frags = g.regions.map((b) => ({ page: b.page, top: b.y, bottom: b.y + b.height }));
    if (g.type === 'paragraph' && where.has(g.sourceId)) byPara.set(g.sourceId, [...(byPara.get(g.sourceId) ?? []), ...frags]);
    else if (g.type === 'table' && tableKey.has(g.sourceId)) tables.set(tableKey.get(g.sourceId)!, frags);
  }
  const items: Item[] = [];
  pn = 0;
  paras.forEach((list, s) => {
    for (const p of list) {
      const frags = [...(byPara.get(String(PID + pn++)) ?? []), ...p.tables.flatMap((t) => tables.get(`${s}:${t}`) ?? [])];
      if (!frags.length) continue;
      const pages = frags.map((f) => f.page);
      items.push({ s, para: p, frags, first: Math.min(...pages), last: Math.max(...pages) });
    }
  });

  // 쪽을 넘는 표는 조판 결과에 첫 쪽 조각만 온다(본문 바닥을 넘어 쪽 끝에서 잘린 조각). 다음 내용이 시작하는 쪽(없으면 끝 쪽)까지
  // 이어진 것으로 보고, 표만 든 사이 쪽과 표로 끝나는 끝 쪽은 꽉 찬 것으로 둔다 (얼마나 찼는지 모르니 넘친 쪽으로 보지 않는다)
  const heights = scene.pages.map((p) => p.height);
  items.forEach((it, k) => {
    const mm = margins[it.s] ?? m;
    if (!mm) return;
    const over = (f: Frag) => f.page === it.last && f.bottom > heights[it.last - 1] - mm.bottom + 10;
    if (!it.frags.some(over)) return;
    const next = items.slice(k + 1).find((x) => x.first >= it.last);
    // 다음 내용이 다른 구역이거나 그 사이에 쪽 나누기가 있으면(자리 없는 빈 쪽 나누기 문단까지) 표는 그 앞 쪽에서 끝난다
    const cut = !!next && (next.s !== it.s || paras[it.s].slice(it.para.index + 1, next.para.index + 1).some((p) => forcedBreak(w, p)));
    const end = Math.max(it.last, next ? next.first - (cut ? 1 : 0) : heights.length);
    const more = (list: Frag[]) => { for (let page = it.last + 1; page <= end; page++) list.push({ page, top: mm.top, bottom: mm.top }); };
    for (const t of it.para.tables) {
      const tf = tables.get(`${it.s}:${t}`);
      if (tf?.some(over)) more(tf);
    }
    more(it.frags);
    for (let page = it.last + 1; page <= end; page++) if (page < end || next?.first !== page) fill[page - 1] = Math.max(fill[page - 1], heights[page - 1] - mm.bottom);
    it.last = end;
  });
  return { pages: scene.pages.length, heights, items, paras, tables, fill };
}

// ── 찾기 ──

/** 제목 꼴: 개요 문단, 또는 □·Ⅰ.·1.·가.·제N장·<…> 로 시작하는 짧은 줄. ○·❍·1)·(1) 은 본문 항목이라 뺀다
 *  (공공 보도자료 502건 실측: 1)·2) 는 표 아래 주석, ❍ 은 ○ 대신 쓰는 둘째 단계) */
const HEAD = /^(?:[□■◆◇▣▶◈◎]|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]|[IVX]{1,4}\s*[.．]|\d{1,2}\s*[.．](?!\d)|[가-하]\s*[.．]|제\s*\d+\s*[장절관편부]|[<〈《【])/;
/** 표 바로 앞 짧은 줄 가운데 그 표에 딸린 것: 표 제목(<…>·[…]·표 1)·단위·붙임 이름 */
const CAPTION = /^(?:[<〈《【[(（]|표\s*\d|붙임)/;
/** 앞 내용에 딸린 주석 (※·*·☞ 줄, 주)·자료:·출처:). 다음 내용과 묶지 않는다 */
const NOTE = /^(?:[*※☞]|주\s*\)|자료\s*[:：]|출처\s*[:：])/;
/** 문장·끝 표시·첨부 부수로 끝나는 줄은 제목이 아니다 (기안문 "1. … 바랍니다." 는 본문 항목, "붙임 … 1부. 끝." 은 첨부 목록) */
const SENTENCE = /(?:다|요|함|임|음|됨|것|바람|바랍니다|끝|\d\s*부)\s*[.．]?\s*$/;

function headingLike(w: Work, it: Item, next: Item): boolean {
  const t = it.para.text;
  if (!t || t.length > 60 || it.para.tables.length || SENTENCE.test(t) || NOTE.test(t)) return false;
  // 개요 문단도 쌍점 뒤에 내용이 붙은 줄("일시: 2026. 3. 5.")은 목록 항목이다 (번호가 자동이라 글에 없다)
  if (w.shapes.info(it.para.paraPr)?.outline) return !/[:：]\s*\S/.test(t);
  if (t.length > 40) return false;
  // "1. 관련: …" 처럼 쌍점 뒤에 내용이 붙은 번호 줄은 본문 항목
  return (HEAD.test(t) && !/[:：]\s*\S/.test(t)) || (next.para.tables.length > 0 && CAPTION.test(t));
}

/** 번호 꼴과 번째 ("가." → 가 0 · "3." → 1 3 · "Ⅱ" → Ⅰ 1). 번호 줄이 아니면 undefined */
const KO_SEQ = '가나다라마바사아자차카타파하';
const ROMAN_SEQ = 'ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ';
function numberOf(t: string): [string, number] | undefined {
  const d = /^\s*(\d{1,2})\s*[.．](?!\d)/.exec(t);
  if (d) return ['1', Number(d[1])];
  const k = /^\s*([가-하])\s*[.．]/.exec(t);
  if (k && KO_SEQ.includes(k[1])) return ['가', KO_SEQ.indexOf(k[1])];
  const r = /^\s*([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])/.exec(t);
  return r ? ['Ⅰ', ROMAN_SEQ.indexOf(r[1])] : undefined;
}
/** b 가 a 의 바로 다음 번호(같은 꼴)인가: "가. …" 바로 뒤 "나. …" 면 둘 다 목록 항목이지 제목이 아니다 */
function nextNumber(a: string, b: string): boolean {
  const x = numberOf(a), y = numberOf(b);
  return !!x && !!y && x[0] === y[0] && y[1] === x[1] + 1;
}

const forcedBreak = (w: Work, p: TopPara) => p.pageBreak || !!w.shapes.info(p.paraPr)?.pageBreakBefore;

interface Stranded { s: number; idx: number[]; page: number; text: string }

/** 쪽 끝에 제목(과 빈 줄)만 남고 내용은 다음 쪽에서 시작하는 곳 */
function stranded(L: Layout, w: Work): Stranded[] {
  const out: Stranded[] = [];
  const items = L.items;
  for (let k = 1; k < items.length; k++) {
    const h = items[k];
    const page = h.last;
    if (h.para.blank || h.first !== page || page >= L.pages) continue;
    let j = k + 1;
    while (j < items.length && items[j].s === h.s && items[j].para.blank) j++;
    const next = items[j];
    if (!next || next.s !== h.s || next.first <= page || forcedBreak(w, next.para)) continue;
    // 그 쪽 맨 위가 제목이면 옮겨도 소용없다
    if (items[k - 1].s !== h.s || items[k - 1].last < page) continue;
    if (w.shapes.info(h.para.paraPr)?.keepWithNext || !headingLike(w, h, next)) continue;
    // 앞뒤가 같은 번호 체계의 이웃 번호면 목록 항목이다(가.~바. 가운데 "나. 위생검사 후 … 입력 철저" 를 제목으로 보고 다음 문단과 함께를 걸어
    // 고시 문서는 회차마다 다음 항목으로 이어 옮기다 "② …" 와 그 목록이 다른 쪽으로 갈렸다)
    let p = k - 1;
    while (p > 0 && items[p].s === h.s && items[p].para.blank) p--;
    if (nextNumber(h.para.text, next.para.text) || (items[p].s === h.s && nextNumber(items[p].para.text, h.para.text))) continue;
    // 같은 수준의 개요 문단이 앞이나 뒤에 이어지면 자동 번호 목록의 항목이다(번호가 글에 없어 위 검사가 듣지 않는다)
    const lv = w.shapes.info(h.para.paraPr)?.level;
    const sameLevel = (q: Item) => q.s === h.s && !q.para.blank && w.shapes.info(q.para.paraPr)?.level === lv;
    if (lv !== undefined && (sameLevel(next) || sameLevel(items[p]))) continue;
    // 사이 빈 문단은 조판 결과에 자리가 없어 items 에 없다: 그 문단까지 다음 문단과 함께여야 제목이 옮겨 간다
    out.push({ s: h.s, idx: L.paras[h.s].slice(h.para.index, next.para.index).map((p) => p.index), page, text: h.para.text });
  }
  return out;
}

interface Spill { s: number; from: number; to: number; page: number; blanks: number[]; text: string }

/** 덩어리(구역, 쪽 나누기로 갈린 부분)의 마지막 쪽에 몇 줄만 넘어간 곳, 또는 덩어리 끝 빈 줄만 든 쪽 */
function spills(L: Layout, w: Work): Spill[] {
  const blocks: Array<{ s: number; from: number; to: number; items: Item[] }> = [];
  L.paras.forEach((list, s) => {
    let from = 0;
    for (let k = 1; k <= list.length; k++) {
      if (k < list.length && !forcedBreak(w, list[k])) continue;
      blocks.push({ s, from, to: k - 1, items: L.items.filter((it) => it.s === s && it.para.index >= from && it.para.index < k) });
      from = k;
    }
  });
  const out: Spill[] = [];
  blocks.forEach((b, i) => {
    const m = pageMargins(w.xml[b.s]);
    if (!m || !b.items.length) return;
    const first = Math.min(...b.items.map((it) => it.first));
    const last = Math.max(...b.items.map((it) => it.last));
    const list = L.paras[b.s];
    // 덩어리 끝 빈 문단들 (글·개체가 있는 마지막 문단 뒤)
    const trailing: number[] = [];
    for (let k = b.to; k >= b.from && list[k].blank; k--) trailing.unshift(k);
    // 빈 문단은 조판 결과에 자리가 없어 쪽만 생긴다: 다음 덩어리 전까지 그려진 것이 없는 쪽이 있으면 끝 빈 줄이 밀린 것
    // 바로 다음 덩어리가 빈 문단뿐이면(일부러 둔 빈 쪽일 수 있다) 보지 않는다
    const nb = blocks[i + 1];
    const nextFirst = !nb ? L.pages + 1 : nb.items.length ? Math.min(...nb.items.map((it) => it.first)) : undefined;
    if (trailing.length && nextFirst && nextFirst - last > 1 && L.fill.slice(last, nextFirst - 1).every((v) => v <= m.top + 1)) {
      out.push({ s: b.s, from: b.from, to: b.to, page: last + 1, blanks: trailing, text: '' });
      return;
    }
    if (last <= first) return;
    const body = L.heights[last - 1] - m.top - m.bottom;
    if (L.fill[last - 1] - m.top > body * SPILL_RATIO) return;
    // 넘친 쪽에 든 것이 끝 빈 줄뿐이면 그 빈 줄을 지운다
    const on = b.items.filter((it) => it.frags.some((f) => f.page === last));
    const blankTail = on.every((it) => it.para.blank && trailing.includes(it.para.index));
    out.push({ s: b.s, from: b.from, to: b.to, page: last, blanks: blankTail ? trailing : [], text: on.find((it) => it.para.text)?.para.text ?? '' });
  });
  return out;
}

interface TableIssue { s: number; start: number; headCells: number[]; first: number; last: number; head: string[] }

/** 쪽을 넘는데 다음 쪽에 제목 줄이 다시 나오지 않는 표 */
function tableIssues(L: Layout, w: Work): TableIssue[] {
  const out: TableIssue[] = [];
  w.xml.forEach((xml, s) => {
    for (const t of topTables(xml)) {
      if (!t.headRows || t.repeats || t.noSplit) continue;
      const pages = [...new Set((L.tables.get(`${s}:${t.start}`) ?? []).map((f) => f.page))];
      if (pages.length < 2) continue;
      out.push({ s, start: t.start, headCells: t.headCells, first: Math.min(...pages), last: Math.max(...pages), head: t.head.filter(Boolean) });
    }
  });
  return out;
}

// ── 고치기 ──

interface ShapeEdit { blank: boolean; from: string; to: string }

/** 문단들의 문단 모양을 고친 복제본으로 바꿔 단다. 바꾼 문단마다 원래·새 모양 id */
function setShapes(w: Work, s: number, idx: number[], change: ShapeChange | ((p: TopPara) => ShapeChange)): ShapeEdit[] {
  const list = topParas(w.xml[s]);
  const tags: Array<{ at: number; set: Record<string, string> }> = [];
  const done: ShapeEdit[] = [];
  for (const i of idx) {
    const p = list[i];
    const nid = p && w.shapes.derive(p.paraPr, typeof change === 'function' ? change(p) : change);
    if (!nid) continue;
    tags.push({ at: p.start, set: { paraPrIDRef: nid } });
    done.push({ blank: p.blank, from: p.paraPr, to: nid });
  }
  if (tags.length) {
    w.xml[s] = editTags(w.xml[s], tags);
    w.touched.add(s);
  }
  return done;
}

const snapshot = (w: Work) => ({ xml: [...w.xml], touched: new Set(w.touched), mark: w.shapes.mark() });
/** 같은 저장점으로 여러 번 되돌릴 수 있게 늘 새 사본으로 (저장점 배열을 그대로 쓰면 다음 시도가 저장점을 덮는다) */
function restore(w: Work, snap: ReturnType<typeof snapshot>): void {
  w.xml = [...snap.xml];
  w.touched = new Set(snap.touched);
  w.shapes.reset(snap.mark);
}

const clip = (s: string, n = 30) => (s.length > n ? `${s.slice(0, outOfNumber(s, n, 1))}…` : s);
const pageRange = (a: number, b: number) => (a === b ? `${a}쪽` : `${a}~${b}쪽`);

/** 쪽 끝 제목을 다음 문단과 함께 둔다 (옮긴 뒤 또 생기면 다시, passes 번까지). only: 이 제목(구역:문단)만 */
async function settleHeadings(w: Work, L: Layout, changes: PageFitChange[], passes = 3, only?: string): Promise<Layout> {
  for (let pass = 0; pass < passes; pass++) {
    const found = stranded(L, w).filter((f) => !only || `${f.s}:${f.idx[0]}` === only);
    if (!found.length) break;
    const snap = snapshot(w);
    const done = found.filter((f) => setShapes(w, f.s, f.idx, { keepWithNext: true }).length);
    if (!done.length) break;
    let next = await measure(w);
    // 실제로 다음 쪽으로 간 제목만 알린다 (안 갔으면 고쳤다고 하지 않는다)
    const movedIn = (lay: Layout) => done.filter((f) => (lay.items.find((x) => x.s === f.s && x.para.index === f.idx[0])?.first ?? 0) > f.page);
    let moved = movedIn(next);
    // 다음 문단과 함께가 여럿 이어지면(제목 뒤 빈 문단) 조판이 앞 문단을 안 옮긴다: 그 제목은 손으로 하듯 문단 앞에서 쪽을 나눈다
    const broke = done.filter((f) => !moved.includes(f) && setShapes(w, f.s, [f.idx[0]], { pageBreakBefore: true }).length);
    if (broke.length) {
      next = await measure(w);
      moved = movedIn(next);
    }
    if (!moved.length) {
      restore(w, snap);
      break;
    }
    for (const f of moved) {
      const how = broke.includes(f) ? '다음 쪽으로 넘겼습니다(문단 앞에서 쪽 나눔)' : '다음 쪽 내용과 함께 두었습니다';
      changes.push({ kind: 'heading', page: f.page, text: f.text, message: `${f.page}쪽 끝에 남은 제목을 ${how}.` });
    }
    L = next;
  }
  return L;
}

/** 실제로 바뀐 것만 적는다: 글 문단 줄 간격(가장 많이 바뀐 값), 빈 줄 줄 간격, 문단 위아래 간격 */
function describe(w: Work, edits: ShapeEdit[]): string {
  const count = new Map<string, number>();
  let blank = false;
  let gap = false;
  for (const e of edits) {
    const a = w.shapes.info(e.from);
    const b = w.shapes.info(e.to);
    if (!a || !b) continue;
    if (a.gap !== b.gap) gap = true;
    if (a.percent === b.percent) continue;
    if (e.blank) blank = true;
    else count.set(`${a.percent}% → ${b.percent}%`, (count.get(`${a.percent}% → ${b.percent}%`) ?? 0) + 1);
  }
  const line = [...count].sort((x, y) => y[1] - x[1])[0]?.[0];
  return [line && `줄 간격 ${line}`, blank && '빈 줄 간격 줄임', gap && '문단 위아래 간격 반으로'].filter(Boolean).join(', ');
}

/** 우리 말이 아닌 오류(압축·조판 라이브러리 원문)는 할 일을 담은 말로 바꾼다 */
const readable = (err: unknown) => (err instanceof Error && /[가-힣]/.test(err.message) ? err : new Error('문서를 읽거나 쪽을 재지 못해 쪽 다듬기를 하지 않았습니다. 한글에서 다시 저장한 뒤 해 보세요.'));

async function start(bytes: Uint8Array): Promise<{ w: Work; L: Layout }> {
  try {
    const { w } = await open(bytes);
    let chars = 0;
    let paras = 0;
    let cells = 0;
    let breaks = 0;
    for (const x of w.orig) {
      for (const m of x.matchAll(/<hp:t\b[^>]*>([^<]*)/g)) chars += m[1].length;
      paras += countOf(x, /<hp:p\b/g);
      cells += countOf(x, /<hp:tc\b/g);
      breaks += countOf(x, /<hp:p\b[^>]*\spageBreak="1"/g);
    }
    // 글이 적어도 쪽 나누기마다 새 쪽이고, 칸·문단이 많으면 조판 한 번에 메모리를 크게 쓴다(빈 표 1만 2천 줄: 조판 뒤에야 거절, 1.2GB)
    if (chars > MAX_PAGES * DENSE_CHARS_PER_PAGE || breaks > MAX_PAGES) throw new Error(TOO_LONG);
    if (paras > MAX_PARTS || cells > MAX_PARTS) throw new Error(TOO_BIG);
    // 줄 배치 정보가 있으면 한글이 저장한 쪽 그대로 잰 것. 지운 뒤 다시 조판한 것과 쪽 수가 다르거나, 쪽 수는 같아도 최상위 문단이
    // 다른 쪽에서 시작하면 이 문서는 쪽 계산을 믿을 수 없다(쪽 수만 보면 표·제목이 미리보기와 다른 쪽에 있다는 지적이 나왔다: 1,029건 중 15건)
    const saved = await measure(w, true);
    if (saved.pages > MAX_PAGES) throw new Error(TOO_LONG);
    const L = await measure(w);
    if (L.pages !== saved.pages) throw new Error(UNSURE);
    const startAt = new Map(saved.items.map((it) => [`${it.s}:${it.para.index}`, it.first]));
    if (L.items.some((it) => { const f = startAt.get(`${it.s}:${it.para.index}`); return f !== undefined && f !== it.first; })) throw new Error(UNSURE);
    return { w, L };
  } catch (err) {
    throw readable(err);
  }
}

/** 고칠 곳만 찾는다 (결재 전 점검) */
export async function scanBytes(bytes: Uint8Array): Promise<PageFitScan> {
  let w: Work;
  let L: Layout;
  try {
    ({ w, L } = await start(bytes));
  } catch (err) {
    // 결재 전 점검의 "못 본 것" 줄에 쓰는 짧은 까닭
    const msg = err instanceof Error ? err.message : String(err);
    return {
      pages: 0, findings: [],
      unsure: msg === UNSURE ? '앱의 쪽 계산이 한글과 달라 보지 못했습니다' : msg === TOO_LONG ? '문서가 길어 보지 않았습니다' : msg === TOO_BIG ? '문단·표 칸이 너무 많아 보지 않았습니다' : '문서를 조판하지 못했습니다',
    };
  }
  const findings: PageFitFinding[] = [
    ...stranded(L, w).map((f) => ({ kind: 'heading' as const, page: f.page, text: f.text, message: `${f.page}쪽 끝에 제목만 남고 내용은 다음 쪽에서 시작합니다.` })),
    ...spills(L, w).map((f) => ({
      kind: 'spill' as const, page: f.page, text: f.text,
      message: f.blanks.length ? `${f.page}쪽에 앞 쪽에서 밀린 빈 줄만 있습니다.` : `${f.page}쪽에는 앞 쪽에서 넘어간 내용이 조금만 있습니다.`,
    })),
    ...tableIssues(L, w).map((t) => ({
      kind: 'table' as const, page: t.first, text: t.head.join(' · '),
      message: `표가 ${pageRange(t.first, t.last)}에 걸치는데 다음 쪽에 제목 줄이 다시 나오지 않습니다.`,
    })),
  ].sort((a, b) => a.page - b.page);
  return { pages: L.pages, findings };
}

/** 고친 HWPX 바이트(고친 것이 없으면 없음)와 결과 */
export async function fitBytes(bytes: Uint8Array, progress?: (message: string) => void): Promise<{ bytes?: Uint8Array; result: PageFitResult }> {
  const begun = await start(bytes);
  const w = begun.w;
  let L = begun.L;
  const before = L.pages;
  const changes: PageFitChange[] = [];
  const notes: string[] = [];

  // 표 제목 줄 (머리 줄이 쪽마다 더 서니 쪽은 같거나 는다. 줄었다고 나오면 조판을 믿을 수 없어 되돌린다)
  const tabs = tableIssues(L, w);
  if (tabs.length) {
    const snap = snapshot(w);
    for (let s = 0; s < w.xml.length; s++) {
      const mine = tabs.filter((t) => t.s === s);
      if (!mine.length) continue;
      w.xml[s] = editTags(w.xml[s], mine.flatMap((t) => [{ at: t.start, set: { repeatHeader: '1' } }, ...t.headCells.map((at) => ({ at, set: { header: '1' } }))]));
      w.touched.add(s);
    }
    const next = await measure(w);
    if (next.pages < L.pages) {
      restore(w, snap);
      notes.push('쪽을 넘는 표의 제목 줄은 앱의 쪽 계산이 맞지 않아 그대로 두었습니다. 한글에서 표 속성의 「제목 줄 자동 반복」을 켜세요.');
    } else {
      const more = next.pages > L.pages ? ` 쪽마다 제목 줄이 더 서서 문서가 ${next.pages - L.pages}쪽 늘었습니다.` : '';
      L = next;
      tabs.forEach((t, i) => changes.push({ kind: 'table', page: t.first, text: t.head.join(' · '), message: `${pageRange(t.first, t.last)}에 걸친 표의 제목 줄이 쪽마다 다시 나오게 했습니다.${i === tabs.length - 1 ? more : ''}` }));
    }
  }

  // 넘친 줄을 먼저 당긴다 (당기면 쪽 끝 제목도 같이 풀리는 일이 많다), 그다음 쪽 끝 제목, 제목을 옮겨 새로 넘친 줄이 생기면 한 번 더
  /** 줄 간격을 줄여도 못 당긴 덩어리 (안내는 마지막 조판의 쪽 번호로 한 줄에 모은다) */
  const failed = new Set<string>();
  L = await pullSpills(w, L, changes, failed, progress);
  // 제목을 옮겨 쪽이 늘고 그 넘친 줄도 못 당기면 제목은 그대로 둔다 (쪽 다듬기로 쪽이 늘지 않게)
  const snap = snapshot(w);
  const kept = { changes: changes.length, notes: notes.length, failed: [...failed] };
  let moved = await settleHeadings(w, L, changes);
  if (changes.length > kept.changes) moved = await pullSpills(w, moved, changes, failed, progress);
  if (moved.pages > L.pages) {
    const grew = moved.pages - L.pages;
    changes.splice(kept.changes);
    notes.splice(kept.notes);
    // 되돌린 문서의 문단 번호로 적은 열쇠로 (되돌린 사이 빈 줄을 지웠으면 번호가 달랐다)
    failed.clear();
    kept.failed.forEach((k) => failed.add(k));
    restore(w, snap);
    // 같이 옮기면 쪽이 늘어도 하나씩은 늘지 않을 수 있다(건설업조사 30쪽: 9쪽 제목은 혼자 옮기면 30쪽 그대로, 17쪽 제목이 2쪽을 늘림).
    // 하나씩 다시 해 보고 쪽을 늘리지 않는 것만 남긴다 (조판을 제목마다 다시 하므로 6곳까지)
    const left: string[] = [];
    for (const f of stranded(L, w).slice(0, 6)) {
      const one = snapshot(w);
      const mark = changes.length;
      const tried = await settleHeadings(w, L, changes, 1, `${f.s}:${f.idx[0]}`);
      if (changes.length > mark && tried.pages <= L.pages) { L = tried; continue; }
      if (changes.length > mark) left.push(`${f.page}쪽 ${clip(f.text, 20)}`);
      changes.splice(mark);
      restore(w, one);
    }
    if (left.length) notes.push(`쪽 끝 제목 ${left.length}곳(${left.join(' · ')})은 다음 쪽으로 옮기면 문서 쪽 수가 늘어 그대로 두었습니다(모두 옮기면 ${grew}쪽 늘어남).`);
  } else L = moved;

  // 넘친 줄 당기기는 한 번에 5곳까지라 남은 곳은 알리고 다시 할 수 있게 한다 (말없이 두면 사본에 넘친 쪽이 남는데 화면은 단추를 숨겼다)
  // 사본을 만들지 않았으면(고친 곳 없음) "사본에서 한 번 더"·다시 하기를 내지 않는다: 원본을 다시 해도 같은 결과였다
  // 쪽 번호는 마지막 조판에서 다시 찾는다: 처음 잰 번호를 적어 두면 앞 덩어리를 당겨 쪽이 줄어도 옛 번호가 나갔다(66차)
  const unpulled = spills(L, w).filter((x) => failed.has(spillKey(x))).map((x) => x.page);
  if (unpulled.length) {
    const pages = [...new Set(unpulled)].sort((a, b) => a - b);
    notes.push(`${pages.slice(0, 8).join('·')}쪽${pages.length > 8 ? ' 등' : ''}에 넘어간 내용은 줄 간격과 빈 줄 간격을 줄여도 앞 쪽에 들어가지 않아 그대로 두었습니다. 내용이나 빈 줄을 조금 줄이면 쪽이 줄어듭니다.`);
  }
  const rest = spills(L, w).filter((x) => !failed.has(`${x.s}:${x.from}`)).map((x) => x.page);
  // 사본이 없으면 다시 해도 같으니 한글에서 할 일을 적는다 (할 일 없이 "보지 않았습니다"만 남았다)
  if (rest.length) notes.push(`그 밖에 ${rest.slice(0, 8).join('·')}쪽${rest.length > 8 ? ' 등' : ''}에 넘친 줄은 이번에 보지 않았습니다.${changes.length ? ' 다듬은 사본에서 쪽 다듬기를 한 번 더 하세요.' : ' 한글에서 그 쪽의 줄 간격이나 빈 줄을 조금 줄여 맞추세요.'}`);
  const result: PageFitResult = { pages_before: before, pages_after: L.pages, changes: changes.sort((a, b) => a.page - b.page), notes, ...(rest.length && changes.length ? { more: true } : {}) };
  if (!changes.length) return { result };
  // 고친 구역은 줄 배치 정보를 지운다 (한글이 열 때 다시 조판). 손대지 않은 구역은 원본 그대로
  w.xml.forEach((xml, s) => w.zip.file(w.names[s], w.touched.has(s) ? stripLinesegs(xml) : w.orig[s]));
  w.zip.file('Contents/header.xml', w.shapes.output());
  return { bytes: await withVersionXml(await pack(w.zip, 6)), result };
}

const spillKey = (x: Spill) => `${x.s}:${x.from}`;

/** 덩어리 끝 빈 줄 n 개를 지우면 같은 구역에서 그 뒤(after 다음) 덩어리의 문단 번호가 n 씩 당겨진다: 열쇠도 같이 당긴다.
 *  안 당기면 옛 열쇠가 다른 덩어리를 가리켜 당길 수 있는 덩어리를 말없이 건너뛰고 못 당긴 덩어리를 두 번 알렸다(66차) */
function shiftKeys(sets: Set<string>[], s: number, after: number, n: number): void {
  for (const set of sets) {
    const keys = [...set].map((k) => {
      const [ks, kf] = k.split(':').map(Number);
      return ks === s && kf > after ? `${ks}:${kf - n}` : k;
    });
    set.clear();
    keys.forEach((k) => set.add(k));
  }
}
const spillRange = (x: Spill) => Array.from({ length: x.to - x.from + 1 }, (_, i) => x.from + i);

/** 덩어리가 걸친 쪽 수 (자리를 아는 문단만) */
function spanOf(L: Layout, x: Spill): number {
  const its = L.items.filter((it) => it.s === x.s && it.para.index >= x.from && it.para.index <= x.to);
  return its.length ? Math.max(...its.map((it) => it.last)) - Math.min(...its.map((it) => it.first)) + 1 : 0;
}

/** 가장 센 단계를 넘친 덩어리 모두에 한꺼번에 걸어 한 번 잰다. 덩어리는 쪽 나누기·구역으로 갈려 서로의 쪽에 영향이 없어
 *  덩어리마다 걸친 쪽 수가 줄었는지 보면 된다. 줄지 않은 덩어리는 약한 단계로도 안 되니 바로 못 당긴 것으로 둔다.
 *  돌려주는 것: 가장 센 단계로 줄어든 덩어리 (덩어리마다 따로 다시 재 보지 않는다) */
async function strongestOnce(w: Work, L: Layout, failed: Set<string>, progress?: (message: string) => void): Promise<Set<string>> {
  const cands = spills(L, w).filter((x) => !x.blanks.length && !failed.has(spillKey(x)));
  const hopeful = new Set<string>();
  if (!cands.length) return hopeful;
  progress?.('넘친 줄을 당길 수 있는 곳을 찾는 중');
  const snap = snapshot(w);
  const top = STEPS[STEPS.length - 1];
  const edited = cands.filter((x) => setShapes(w, x.s, spillRange(x), (p) => (p.blank ? top.blank : top.body)).length);
  const next = edited.length ? await measure(w) : L;
  restore(w, snap);
  for (const x of cands) {
    if (edited.includes(x) && spanOf(next, x) < spanOf(L, x)) hopeful.add(spillKey(x));
    else failed.add(spillKey(x));
  }
  return hopeful;
}

/** 넘친 줄 당기기 (덩어리마다 한 번, 줄 간격을 줄여도 안 되던 덩어리는 다시 해 보지 않는다).
 *  한 번에 당긴 곳 5곳까지(시도는 20곳까지): 당기지 못한 곳까지 세면 고칠 수 없는 덩어리에 한도를 다 써 사본 없이 "다시 하기"만 남았다.
 *  가장 센 단계로도 못 당기는 덩어리는 먼저 한 번에 걸러 20곳에 세지 않는다(못 당길 덩어리 25개가 앞에 있으면 뒤의 당길 수 있는
 *  덩어리를 끝내 보지 못해 55쪽 문서가 바뀐 곳 없이 그대로였다) */
async function pullSpills(w: Work, L: Layout, changes: PageFitChange[], failed: Set<string>, progress?: (message: string) => void): Promise<Layout> {
  const tried = new Set<string>();
  const hopeful = await strongestOnce(w, L, failed, progress);
  let pulled = 0;
  for (let pass = 0; pass < 20 && pulled < 5;) {
    const sp = spills(L, w).find((x) => !tried.has(spillKey(x)) && !failed.has(spillKey(x)));
    if (!sp) break;
    tried.add(spillKey(sp));
    progress?.(`${sp.page}쪽에 넘친 줄을 당겨 보는 중`);
    const snap = snapshot(w);
    let done = false;
    const range = spillRange(sp);
    if (sp.blanks.length) {
      const list = topParas(w.xml[sp.s]);
      w.xml[sp.s] = cutRanges(w.xml[sp.s], sp.blanks.map((i) => list[i]));
      w.touched.add(sp.s);
      const next = await measure(w);
      if (plausible(L.pages, next.pages)) {
        changes.push({ kind: 'blank', page: sp.page, text: '', message: `끝에 있던 빈 줄 ${sp.blanks.length}개를 지워 ${sp.page}쪽을 없앴습니다.` });
        L = next;
        done = true;
        shiftKeys([failed, hopeful, tried], sp.s, sp.to, sp.blanks.length);
      } else restore(w, snap);
    }
    // 단계는 갈수록 세다: 가장 센 단계로도 쪽이 줄지 않으면 약한 단계도 안 된다. 못 당길 덩어리에 단계 수만큼 조판하지 않게 먼저 한 번 본다
    // (쪽 나누기로 갈린 24덩어리 47쪽 문서: 조판 102번·8초를 쓰고 바꾼 곳 없음)
    // 한꺼번에 잰 것에서 줄어든 덩어리는 다시 재지 않는다 (빈 줄 지우기 덩어리·당긴 뒤 새로 생긴 덩어리만 여기서 잰다)
    let hopeless = false;
    if (!done && !hopeful.has(spillKey(sp))) {
      const top = STEPS[STEPS.length - 1];
      hopeless = !setShapes(w, sp.s, range, (p) => (p.blank ? top.blank : top.body)).length || (await measure(w)).pages >= L.pages;
      restore(w, snap);
    }
    for (const step of done || hopeless ? [] : STEPS) {
      const edits = setShapes(w, sp.s, range, (p) => (p.blank ? step.blank : step.body));
      if (!edits.length) continue;
      const extra: PageFitChange[] = [];
      const next = await settleHeadings(w, await measure(w), extra, 1);
      if (plausible(L.pages, next.pages)) {
        const how = describe(w, edits);
        changes.push({ kind: 'spill', page: sp.page, text: sp.text, message: `${sp.page}쪽에 넘친 줄을 앞 쪽으로 당겼습니다(${how}).` }, ...extra);
        L = next;
        done = true;
        break;
      }
      restore(w, snap);
    }
    if (done) pulled++;
    else failed.add(spillKey(sp));
    // 가장 센 단계로도 안 되던 덩어리는 시도 20곳에 세지 않는다
    if (!hopeless) pass++;
  }
  return L;
}

registerJob('page-fit', ({ bytes, scan }: { bytes: Uint8Array; scan?: boolean }, port) => (scan ? scanBytes(bytes) : fitBytes(bytes, (message) => port.send({ message }))));

function assertHangul(path: string): void {
  const fmt = formatOf(path);
  if (fmt === 'hwp3') throw new Error(OLD_HWP);
  if (fmt !== 'hwp' && fmt !== 'hwpx') throw new Error('쪽 다듬기는 한글 문서(HWP·HWPX)만 됩니다. 한글 문서를 골라 다시 하세요.');
}

/** 쪽 나눔 점검 결과 — 같은 파일(경로·수정 시각·크기)이면 다시 짜지 않는다. 다시 점검할 때마다 새 작업자를 띄워 문서를 두 번씩 다시 짰다 */
const scanCache = new Map<string, PageFitScan>();
const SCAN_CACHE_MAX = 16;

/** 결재 전 점검: 쪽 나눔에서 손볼 곳 */
export async function pageFitScan(path: string, signal?: AbortSignal): Promise<PageFitScan> {
  assertHangul(path);
  const st = await stat(path);
  const key = `${path}\0${st.mtimeMs}\0${st.size}`;
  const hit = scanCache.get(key);
  if (hit) return hit;
  const r = await runJob<PageFitScan>('page-fit', { bytes: new Uint8Array(await readFile(path)), scan: true }, { signal }).result;
  scanCache.set(key, r);
  if (scanCache.size > SCAN_CACHE_MAX) scanCache.delete(scanCache.keys().next().value!);
  return r;
}

/** 쪽 다듬기 사본 이름 꼬리 ("이름_쪽맞춤.hwpx", 같은 이름이 있으면 "이름_쪽맞춤 (2).hwpx") */
const FIT_COPY = /_쪽맞춤(?: \(\d+\))?$/;

/** 쪽 다듬기: 고친 사본을 "이름_쪽맞춤.hwpx" 로 (고칠 곳이 없으면 사본을 만들지 않는다).
 *  이 앱이 만든 사본(이름 꼬리 _쪽맞춤, 앱이 마지막으로 쓴 판 그대로)에서 다시 하면(more) 그 사본에 다시 쓴다:
 *  새 사본을 만들면 "_쪽맞춤_쪽맞춤" 이름과 쓸모없는 중간 사본이 남았다. 사람이 고친 사본·다른 이름의 문서는 늘 새 사본
 *  (사본의 새 사본은 "이름_쪽맞춤 (2)": 꼬리를 한 번 더 붙이지 않는다) */
export async function pageFit(p: { path: string; output_path?: string }, signal?: AbortSignal): Promise<PageFitResult> {
  assertHangul(p.path);
  const r = await runJob<{ bytes?: Uint8Array; result: PageFitResult }>('page-fit', { bytes: new Uint8Array(await readFile(p.path)) },
    { signal, onMessage: (m: { message: string }) => sendProgress({ current: 0, total: 0, message: m.message }) }).result;
  if (!r.bytes) return r.result;
  if (!p.output_path && /\.hwpx$/i.test(p.path) && FIT_COPY.test(stemOf(p.path)) && await sameAsLastWritten(p.path).catch(() => false)) {
    await atomicWriteFile(p.path, r.bytes);
    await rememberWritten(p.path, r.bytes).catch(() => undefined);
    return { ...r.result, output_path: p.path };
  }
  // 사본은 늘 HWPX 다: 받은 이름이 .hwp 여도 확장자를 맞춘다(HWPX 바이트가 .hwp 이름으로 남았다)
  const output_path = p.output_path && !/\.hwpx$/i.test(p.output_path) ? p.output_path.replace(/(\.[^./\\]*)?$/, '.hwpx') : p.output_path;
  // 자리를 먼저 잡는다: 같은 문서 쪽 다듬기 두 건이 같은 이름을 골라 하나가 다른 하나를 덮었다. 쓰기가 실패하면 잡아 둔 빈 파일을 지운다
  // 꼬리는 한 번만 붙인다: 사람이 고친 사본이나 기록을 지운 뒤(작업 흔적 지우기)의 사본에서 다시 하면 "이름_쪽맞춤_쪽맞춤.hwpx" 가 됐다.
  // 원래 이름에 꼬리를 붙여 그 자리의 사본 옆에 "이름_쪽맞춤 (2).hwpx" 로 잡는다 (97차 k42)
  const stem = stemOf(p.path).replace(FIT_COPY, '') || stemOf(p.path);
  const out = outputFile({ output_path, source: p.path, name: `${stem}_쪽맞춤.hwpx`, claim: true });
  await atomicWriteFile(out, r.bytes).catch(async (err) => { await rm(out, { force: true }).catch(() => undefined); throw err; });
  // 앱이 쓴 판으로 적어 둔다: 이 사본에서 다시 할 때 같은 이름으로 다시 쓸지 가른다
  await rememberWritten(out, r.bytes).catch(() => undefined);
  return { ...r.result, output_path: out };
}

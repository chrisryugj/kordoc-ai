/** 나란히 비교 (compare_visual) — 두 문서를 쪽 모양 그대로 놓고 바뀐 글자 자리에 칠할 상자를 낸다
 *
 * 1) 쪽 위 글자 자리: HWP·HWPX 는 kordoc 쪽 SVG(화면 미리보기와 같은 조판, 글 조각마다 <text>), PDF 는 PDFium 글자 상자.
 * 2) kordoc compare 의 블록 차이(바뀐 어절)를 그 글자들에 맞춘다: 블록 글을 문서 차례대로 쪽 글자 줄에서 찾고
 *    (그대로 있으면 바로, 아니면 근처 창에서 LCS), 바뀐 글자만 상자로 묶는다.
 * 좌표는 쪽 폭·높이에 대한 비율(0~1)이라 화면 배율과 상관없다.
 */

import { readFile } from 'node:fs/promises';
import { blocksToMarkdown, type BlockDiff, type IRBlock } from 'kordoc';
import type { CompareVisualResult, VisualChange, VisualMark, VisualSide } from '../../types/rpc-contract.js';
import { sendProgress } from '../../infra/progress.js';
import { formatOf } from '../files/format.js';
import { tooBigForRhwp } from '../render/rhwp.js';
import { kordocPages } from '../render/kordoc-preview.js';
import { openPdf } from '../render/pdfium.js';
import { blockText, compareRows, diffFiles, imageChanged, INLINE_LINK, wordDiff } from './index.js';

/** 쪽 위 글자 하나 (쪽 단위 좌표: rhwp 는 px, PDF 는 pt) */
export interface Glyph { c: string; p: number; x: number; y: number; w: number; h: number }
/** 쪽 위 그림 하나 (글자와 같은 단위). seq: 쪽 SVG 에서 이 그림 앞에 나온 글자 수 (어느 글자 뒤의 그림인가) */
export interface ImageBox { p: number; x: number; y: number; w: number; h: number; seq: number }
interface Layout { pages: Array<{ width: number; height: number }>; glyphs: Glyph[]; images?: ImageBox[]; pdf?: boolean }

const SPACE = /\s/;
const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unescapeXml = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITY[e.toLowerCase()] ?? m);
const num = (attrs: string, name: string) => {
  const m = new RegExp(`\\b${name}="(-?[\\d.]+)"`).exec(attrs);
  return m ? Number(m[1]) : undefined;
};
/** 한글·한자·전각은 글자 크기만큼, 나머지는 절반쯤 */
const wide = (c: string) => (c.codePointAt(0) ?? 0) >= 0x1100;

type Mat = [number, number, number, number, number, number];
const mul = (a: Mat, b: Mat): Mat => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
/** transform 속성 → 행렬 (matrix·translate·scale 만: 쪽 SVG 에 쓰이는 것) */
function parseTransform(t: string): Mat {
  let m: Mat = [1, 0, 0, 1, 0, 0];
  for (const f of t.matchAll(/(matrix|translate|scale)\(([^)]*)\)/g)) {
    const v = f[2].split(/[\s,]+/).filter(Boolean).map(Number);
    const g: Mat = f[1] === 'matrix' && v.length >= 6 ? [v[0], v[1], v[2], v[3], v[4], v[5]]
      : f[1] === 'translate' ? [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0]
      : f[1] === 'scale' ? [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0] : [1, 0, 0, 1, 0, 0];
    m = mul(m, g);
  }
  return m;
}

/** 쪽 SVG → 글자 자리. <text> 는 x·y 또는 transform="translate(x,y) scale(sx,…)" 로 놓인다(rhwp 0.8.7).
 *  kordoc 쪽 SVG 는 글 조각마다 <text>(textLength 로 폭 고정)이고 표·도형 안 글은 <g transform> 안에 있어 묶음 변환을 곱한다 */
export function svgGlyphs(svg: string, page: number, images?: ImageBox[]): Glyph[] {
  const out: Array<Glyph & { fs: number; sx: number; tl?: number }> = [];
  const stack: Mat[] = [[1, 0, 0, 1, 0, 0]];
  let defs = 0;
  // 그림(<use>·<image>)도 images 에 모은다: 그림만 바뀐 곳은 글자가 없어 쪽 자리를 못 잡았다. <defs> 안의 그림 정의는 쪽에 그린 것이 아니다
  for (const m of svg.matchAll(/<g\b([^>]*)>|<\/g>|<text\b([^>]*)>([^<]*)<\/text>|<(?:use|image)\b([^>]*)>|<defs\b[^>]*>|<\/defs>/g)) {
    if (m[0] === '</g>') { if (stack.length > 1) stack.pop(); continue; }
    if (m[0].startsWith('<defs')) { if (!m[0].endsWith('/>')) defs++; continue; }
    if (m[0] === '</defs>') { defs = Math.max(0, defs - 1); continue; }
    if (m[4] !== undefined) {
      const w = num(m[4], 'width');
      const h = num(m[4], 'height');
      if (!images || defs || !w || !h) continue;
      const t = /\btransform="([^"]*)"/.exec(m[4]);
      const M = t ? mul(stack[stack.length - 1], parseTransform(t[1])) : stack[stack.length - 1];
      const x = num(m[4], 'x') ?? 0;
      const y = num(m[4], 'y') ?? 0;
      const xs = [x, x + w].flatMap((px) => [y, y + h].map((py) => [M[0] * px + M[2] * py + M[4], M[1] * px + M[3] * py + M[5]]));
      const x0 = Math.min(...xs.map((v) => v[0])), y0 = Math.min(...xs.map((v) => v[1]));
      images.push({ p: page, x: x0, y: y0, w: Math.max(...xs.map((v) => v[0])) - x0, h: Math.max(...xs.map((v) => v[1])) - y0, seq: out.length });
      continue;
    }
    if (m[1] !== undefined) {
      if (m[1].trimEnd().endsWith('/')) continue;
      const t = /\btransform="([^"]*)"/.exec(m[1]);
      stack.push(t ? mul(stack[stack.length - 1], parseTransform(t[1])) : stack[stack.length - 1]);
      continue;
    }
    const M = stack[stack.length - 1];
    const attrs = m[2];
    const content = unescapeXml(m[3]);
    if (!content.trim()) continue;
    const fs = num(attrs, 'font-size') ?? 12;
    const tr = /translate\((-?[\d.]+)[ ,]+(-?[\d.]+)\)(?:\s*scale\((-?[\d.]+))?/.exec(attrs);
    const x0 = tr ? Number(tr[1]) : num(attrs, 'x') ?? 0;
    const y = tr ? Number(tr[2]) : num(attrs, 'y') ?? 0;
    const sx = tr?.[3] ? Number(tr[3]) : 1;
    const chars = Array.from(content);
    const tl = num(attrs, 'textLength');
    const each = tl != null ? (tl * sx) / chars.length : undefined;
    let x = x0;
    const kx = Math.hypot(M[0], M[1]), ky = Math.hypot(M[2], M[3]);
    for (const c of chars) {
      const w = each ?? fs * sx * (wide(c) ? 1 : 0.55);
      const top = y - fs * 0.88;
      if (!SPACE.test(c)) out.push({ c, p: page, x: M[0] * x + M[2] * top + M[4], y: M[1] * x + M[3] * top + M[5], w: w * kx, h: fs * 1.12 * ky, fs: fs * ky, sx: sx * kx, tl: each == null ? undefined : each * kx });
      x += w;
    }
  }
  // 같은 줄 다음 글자까지를 폭으로 (글자 사이 간격·장평이 들어간 실제 자리)
  for (let i = 0; i < out.length - 1; i++) {
    const a = out[i];
    const b = out[i + 1];
    const gap = b.x - a.x;
    if (a.tl == null && Math.abs(b.y - a.y) < 0.5 && gap > 0 && gap < a.fs * 1.6) a.w = Math.min(gap, a.fs * a.sx * 1.05);
  }
  return out.map(({ c, p, x, y, w, h }) => ({ c, p, x, y, w, h }));
}

async function hangulLayout(bytes: Uint8Array, signal?: AbortSignal): Promise<Layout | string> {
  const pages: Layout['pages'] = [];
  const glyphs: Glyph[] = [];
  const images: ImageBox[] = [];
  for await (const pg of kordocPages(bytes, undefined, signal)) {
    signal?.throwIfAborted();
    // 쪽 SVG 좌표(viewBox: kordoc 은 pt)를 쪽 크기 단위(px)로
    const vb = /viewBox="[\d.\s-]*?\s([\d.]+)\s+[\d.]+"/.exec(pg.svg);
    const k = vb && Number(vb[1]) > 0 ? pg.width / Number(vb[1]) : 1;
    const imgs: ImageBox[] = [];
    const g = svgGlyphs(pg.svg, pages.length, imgs).map((x) => (k === 1 ? x : { ...x, x: x.x * k, y: x.y * k, w: x.w * k, h: x.h * k }));
    if (glyphs.length + g.length > MAX_GLYPHS) return TOO_MANY_GLYPHS;
    for (const b of imgs) images.push({ ...b, x: b.x * k, y: b.y * k, w: b.w * k, h: b.h * k, seq: b.seq + glyphs.length });
    // 펼쳐 넣으면(push(...g)) 글자가 수십만 개인 쪽에서 RangeError
    for (const x of g) glyphs.push(x);
    pages.push({ width: pg.width, height: pg.height });
  }
  return { pages, glyphs, images };
}

/** @hyzyla/pdfium 은 글자 상자 함수를 감싸 두지 않아 모듈 함수를 바로 부른다 (getText 와 같은 방식) */
interface PdfMod {
  _FPDFText_LoadPage(page: number): number;
  _FPDFText_ClosePage(tp: number): void;
  _FPDFText_CountChars(tp: number): number;
  _FPDFText_GetUnicode(tp: number, i: number): number;
  _FPDFText_GetCharBox(tp: number, i: number, l: number, r: number, b: number, t: number): number;
  _FPDF_ClosePage(page: number): void;
  _FPDF_PageToDevice(page: number, sx: number, sy: number, w: number, h: number, rot: number, px: number, py: number, dx: number, dy: number): number;
  HEAPF64: Float64Array;
  HEAPU8: Uint8Array;
  wasmExports: { malloc(n: number): number; free(p: number): void };
}

/** PDF 글자 상자를 읽는 쪽 수 한도 (엔진 스레드에서 돈다. 넘으면 대조표로) */
const PDF_MAX_PAGES = 600;
/** 한 문서의 글자 상자 수 한도 — 글자마다 객체 하나라, 한 쪽에 글자 수백만 개를 적은 PDF 하나로 엔진 메모리가 바닥난다. 넘으면 대조표로
 *  (빽빽한 600쪽도 쪽당 3천 자면 180만) */
const MAX_GLYPHS = 2_000_000;
const TOO_MANY_GLYPHS = '글자가 아주 많은 문서라 나란히 보기를 만들지 않았습니다. 대조표로 보세요.';
/** 이만큼 쪽마다 한 번 숨을 돌린다 (멈추기·진행 알림·다른 요청이 끼어들게) */
const PDF_YIELD_EVERY = 8;

async function pdfLayout(bytes: Uint8Array, signal?: AbortSignal): Promise<Layout | string> {
  const doc = await openPdf(bytes);
  const pages: Layout['pages'] = [];
  const glyphs: Glyph[] = [];
  try {
    const count = doc.getPageCount();
    if (count > PDF_MAX_PAGES) return '쪽이 아주 많은 문서라 나란히 보기를 만들지 않았습니다. 대조표로 보세요.';
    for (let n = 0; n < count; n++) {
      if (n % PDF_YIELD_EVERY === PDF_YIELD_EVERY - 1) await new Promise((r) => setImmediate(r));
      signal?.throwIfAborted();
      const page = doc.getPage(n);
      const { originalWidth: W, originalHeight: H } = page.getOriginalSize();
      pages.push({ width: W, height: H });
      const raw = page as unknown as { module: PdfMod; pageIdx: number };
      const mod = raw.module;
      const tp = mod._FPDFText_LoadPage(raw.pageIdx);
      if (!tp) { mod._FPDF_ClosePage(raw.pageIdx); continue; }
      // 글자 상자(쪽 좌표) → 그린 쪽 위 자리: PDFium 이 쪽 회전(/Rotate)·CropBox 를 반영해 바꾼다(가리기와 같은 방식).
      // 정수로 돌려주므로 10배 크게 잡아 바꾼 뒤 나눈다
      const Q = 10;
      const buf = mod.wasmExports.malloc(48);
      const toDev = (px: number, py: number): [number, number] => {
        mod._FPDF_PageToDevice(raw.pageIdx, 0, 0, Math.round(W * Q), Math.round(H * Q), 0, px, py, buf + 32, buf + 36);
        const v = new Int32Array(mod.HEAPU8.buffer, buf + 32, 2);
        return [v[0] / Q, v[1] / Q];
      };
      try {
        const total = mod._FPDFText_CountChars(tp);
        if (glyphs.length + total > MAX_GLYPHS) return TOO_MANY_GLYPHS;
        for (let i = 0; i < total; i++) {
          const c = String.fromCodePoint(mod._FPDFText_GetUnicode(tp, i) || 32);
          if (SPACE.test(c) || c < ' ') continue;
          if (!mod._FPDFText_GetCharBox(tp, i, buf, buf + 8, buf + 16, buf + 24)) continue;
          const [l, r, b, t] = mod.HEAPF64.subarray(buf / 8, buf / 8 + 4);
          const [ax, ay] = toDev(l, t);
          const [bx, by] = toDev(r, b);
          const x0 = Math.min(ax, bx);
          const y0 = Math.min(ay, by);
          const h = Math.max(Math.max(ay, by) - y0, 1);
          glyphs.push({ c, p: n, x: x0, y: y0 - h * 0.1, w: Math.max(Math.max(ax, bx) - x0, 1), h: h * 1.2 });
        }
      } finally {
        mod.wasmExports.free(buf);
        mod._FPDFText_ClosePage(tp);
        mod._FPDF_ClosePage(raw.pageIdx);
      }
    }
  } finally {
    doc.destroy();
  }
  return { pages, glyphs, pdf: true };
}

/** 쪽 모양이 있는 형식만 (화면이 쪽을 그리는 형식과 같다). 없으면 그 까닭 */
export async function layoutOf(path: string, signal?: AbortSignal): Promise<Layout | string> {
  const fmt = formatOf(path);
  if (fmt !== 'hwp' && fmt !== 'hwpx' && fmt !== 'pdf') return '이 형식은 쪽 모양이 없어 대조표로만 볼 수 있습니다.';
  const bytes = new Uint8Array(await readFile(path));
  try {
    if (fmt === 'pdf') return await pdfLayout(bytes, signal);
    if (await tooBigForRhwp(bytes)) return '쪽이 아주 많은 문서라 나란히 보기를 만들지 않았습니다. 대조표로 보세요.';
    return await hangulLayout(bytes, signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    return '이 문서는 쪽 모양을 그리지 못했습니다. 대조표로 보세요.';
  }
}

// ─── 블록 글 → 맞출 글자 (공백 없이, 바뀐 글자 표시) ───

/** 맞추기용 블록 글 — 표는 칸 글을 차례대로(칸 사이는 \u0001), 목록은 항목 글. 화면 대조표 글(blockText)과 달리 구분 기호를 넣지 않는다 */
export function alignText(b?: IRBlock): string {
  if (!b) return '';
  if (b.type === 'paragraph' || b.type === 'heading') return pageText(b.text ?? '');
  if (b.type === 'image' || b.type === 'separator') return '';
  if (b.type === 'table' && b.table) {
    const body = b.table.cells.map((row) => row.map((c) => (c.blocks?.length ? c.blocks.map(alignText).join('\n') : pageText(c.text))).join(' \u0001 ')).join('\n');
    // 칸 안 표의 캡션 (본문 표의 캡션은 liftCaptions 가 문단으로 풀어 여기 없다)
    const cap = pageText(b.table.caption ?? '');
    return !cap ? body : b.table.captionBelow ? `${body}\n${cap}` : `${cap}\n${body}`;
  }
  if (b.children?.length) return b.children.map(alignText).join('\n');
  // 줄 머리의 목록 기호·번호만 뺀다 (본문의 "2026. 11. 5." 같은 날짜는 이스케이프돼 있어 남는다), 그다음 이스케이프를 푼다
  return pageText(blocksToMarkdown([b]).replace(/^[\s>#*\-+]*(?:\d+\.\s+)?/gm, ''));
}

/** 블록 글 → 쪽에 찍힌 글: 첨자·밑줄 표지(<sup>·<sub>·<u>, 원문 글자 "\<sub>" 는 남김)와 사설 영역 글머리 글자는 쪽 글에 없어
 *  그 문단은 바뀐 자리 상자와 쪽을 못 찾았다(코퍼스 40문서 중 9문서 12블록) */
const pageText = (s: string) => unescapeMd(s.replace(INLINE_LINK, '$1').replace(/(?<!\\)<\/?(?:su[pb]|u)>/g, '')).replace(/[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu, '');

/** 블록 글의 마크다운 이스케이프(\$·\~·\* …)는 쪽에 없는 글자라 뺀다 */
const unescapeMd = (s: string) => s.replace(/\\([\\`*_{}[\]()#+\-.!|~$<>])/g, '$1');

/** ins: 이쪽에 바뀐 글자가 없는 바뀜(다른 쪽에 낱말만 넣음·뺌)에서 다른 쪽 글이 들어갈 자리(이쪽 글자 차례) */
interface Unit { chars: string[]; mask: boolean[]; ins?: number }

/** 이쪽 글자는 모두 그대로이고 다른 쪽에만 바뀐 글자가 있으면, 다른 쪽 바뀐 첫 글자 앞의 같은 글자 수가 이쪽에서 들어갈 자리다
 *  (낱말만 넣은 바뀜은 원본 쪽에 칠할 글자가 없어 원본 쪽 자리가 비고 목록이 "-/1쪽"이었다) */
function withInsert(own: Unit, other: Unit): Unit {
  if (own.mask.some(Boolean) || !other.mask.some(Boolean)) return own;
  const ins = other.mask.indexOf(true);
  return { ...own, ins };
}

/** 조각(글·바뀜) → 공백·칸 구분을 뺀 글자와 바뀜 표시 */
function unitOf(segs: Array<{ text: string; changed: boolean }>): Unit {
  const chars: string[] = [];
  const mask: boolean[] = [];
  for (const s of segs) for (const c of s.text) if (!SPACE.test(c) && c !== '\u0001') { chars.push(c); mask.push(s.changed); }
  return { chars, mask };
}

// ─── 글자 줄에 맞추기 ───

const CHUNK = 500;

/** t 를 S[from…] 근처 창에서 LCS 로 맞춘 짝 (t 차례, S 차례). 같은 점수면 앞쪽 글자를 먼저 잡는다 */
function lcsPairs(t: string[], S: string[], from: number): Array<[number, number]> {
  const W = Math.min(S.length - from, t.length * 2 + 300);
  if (W <= 0 || !t.length) return [];
  const w = W + 1;
  const dp = new Uint16Array((t.length + 1) * w);
  for (let i = t.length - 1; i >= 0; i--) {
    for (let j = W - 1; j >= 0; j--) {
      dp[i * w + j] = t[i] === S[from + j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < t.length && j < W) {
    if (t[i] === S[from + j] && dp[i * w + j] === dp[(i + 1) * w + j + 1] + 1) { pairs.push([i, from + j]); i++; j++; }
    else if (dp[i * w + j + 1] >= dp[(i + 1) * w + j]) j++;
    else i++;
  }
  return pairs;
}

/** 한 덩어리를 맞춘다: 그대로 있으면 그 자리, 아니면 LCS. 절반도 못 맞추면 버린다. 돌려주는 값: [t 차례 → S 차례] 짝과 다음 출발점 */
function place(t: string[], S: string[], joined: string, from: number): { pairs: Array<[number, number]>; next: number } | null {
  const str = t.join('');
  // 가까운 곳만 본다 (문서 끝까지 훑으면 블록이 많을 때 느리다)
  const near = joined.slice(from, from + 3000 + t.length * 4).indexOf(str);
  const at = near < 0 ? -1 : from + near;
  if (at >= 0) return { pairs: t.map((_, k) => [k, at + k]), next: at + t.length };
  // 블록 차례와 쪽 위 차례가 다를 때(발신 명의·표·글상자): 문서 전체에서 딱 한 번 나오는 그대로의 글이면 그 자리. 출발점은 뒤로 돌리지 않는다
  if (t.length >= 4) {
    const any = joined.indexOf(str);
    if (any >= 0 && joined.indexOf(str, any + 1) < 0) return { pairs: t.map((_, k) => [k, any + k]), next: Math.max(from, any + t.length) };
  }
  const pairs = lcsPairs(t, S, from);
  // 짧은 덩어리일수록 더 많이 맞아야 하고, 맞은 글자가 덩어리보다 훨씬 넓게 흩어져 있으면 다른 곳의 글자를 주운 것이다
  // (예: "1.개요"가 "1)개요"로 그려졌는데 100자 뒤의 "1."과 "개요"를 잡으면 그 사이 바뀐 곳을 다 건너뛴다). 그러면 칠하지 않고 출발점도 그대로
  if (pairs.length < Math.max(1, t.length * (t.length < 20 ? 0.75 : 0.5))) return null;
  const span = pairs[pairs.length - 1][1] - pairs[0][1] + 1;
  if (span > t.length * 1.5 + 20) return null;
  return { pairs, next: pairs[pairs.length - 1][1] + 1 };
}

/** 한 쪽 글자 줄에 블록들을 차례로 맞춰, 글자마다 [바뀜 번호 | -1] 과 블록마다 그 앞까지 맞춘 마지막 글자(-1: 아직 없음)를 낸다.
 *  이쪽에 없는 블록은 그 글자 바로 뒤가 들어갈 자리다 (다음 글자 앞으로 잡으면 문서 끝에 넣은 내용이 쪽 번호 옆에 붙는다) */
export function alignSide(units: Array<Unit | null>, glyphs: Glyph[]): {
  hit: Int32Array; after: number[]; first: number[]; insAt: Array<{ g: number; before: boolean } | null>;
} {
  // 아스트랄 글자는 한 칸으로 (indexOf 차례와 글자 차례를 맞추려고)
  const S = glyphs.map((g) => (g.c.length > 1 ? '�' : g.c));
  const joined = S.join('');
  const hit = new Int32Array(S.length).fill(-1);
  const after: number[] = [];
  /** 블록마다 맞춘 첫 글자 (-1: 못 맞춤) */
  const first: number[] = [];
  /** 블록마다 다른 쪽 글이 들어갈 자리: 그 글자 뒤(before 면 앞). 맞춘 글자 가운데 들어갈 자리 바로 앞(없으면 바로 뒤) 것 */
  const insAt: Array<{ g: number; before: boolean } | null> = [];
  let cur = 0;
  let last = -1;
  units.forEach((u, k) => {
    after.push(last);
    first.push(-1);
    insAt.push(null);
    if (!u || !u.chars.length) return;
    const t = u.chars.map((c) => (c.length > 1 ? '�' : c));
    let prev: { ti: number; si: number } | null = null;
    let next: { ti: number; si: number } | null = null;
    for (let off = 0; off < t.length; off += CHUNK) {
      const part = t.slice(off, off + CHUNK);
      const r = place(part, S, joined, cur);
      if (!r) continue;
      for (const [ti, si] of r.pairs) {
        if (u.mask[off + ti]) hit[si] = k;
        if (u.ins === undefined) continue;
        if (off + ti < u.ins) { if (!prev || off + ti > prev.ti) prev = { ti: off + ti, si }; }
        else if (!next || off + ti < next.ti) next = { ti: off + ti, si };
      }
      if (first[k] < 0) first[k] = r.pairs[0][1];
      last = r.pairs[r.pairs.length - 1][1];
      cur = r.next;
    }
    if (prev) insAt[k] = { g: prev.si, before: false };
    else if (next) insAt[k] = { g: next.si, before: true };
  });
  return { hit, after, first, insAt };
}

/** 바뀐 글자 → 줄마다 하나로 묶은 상자 (쪽 비율 좌표) */
function marksOf(hit: Int32Array, glyphs: Glyph[], pages: Layout['pages'], kind: VisualMark['kind']): VisualMark[] {
  const out: VisualMark[] = [];
  let open: { change: number; p: number; x0: number; y0: number; x1: number; y1: number } | null = null;
  const flush = () => {
    if (!open) return;
    const pg = pages[open.p];
    out.push({ page: open.p + 1, change: open.change, kind, x: open.x0 / pg.width, y: open.y0 / pg.height, w: (open.x1 - open.x0) / pg.width, h: (open.y1 - open.y0) / pg.height });
    open = null;
  };
  for (let i = 0; i < glyphs.length; i++) {
    const k = hit[i];
    const g = glyphs[i];
    if (k < 0) { flush(); continue; }
    const sameLine = open && open.change === k && open.p === g.p && Math.abs(g.y - open.y0) < g.h * 0.5 && g.x >= open.x0 - g.h && g.x - open.x1 < g.h * 1.5;
    if (open && sameLine) {
      open.x1 = Math.max(open.x1, g.x + g.w);
      open.y1 = Math.max(open.y1, g.y + g.h);
      continue;
    }
    flush();
    open = { change: k, p: g.p, x0: g.x, y0: g.y, x1: g.x + g.w, y1: g.y + g.h };
  }
  flush();
  return out;
}

/** 다른 쪽에만 있는 블록이 이쪽에 들어갈(빠진) 자리 — 앞 블록 마지막 글자 바로 뒤(문서 맨 앞이면 첫 글자 앞)에 세로 막대 */
function gapMark(after: number, glyphs: Glyph[], pages: Layout['pages'], change: number, before = after < 0): VisualMark | null {
  const g = glyphs[Math.max(0, after)];
  if (!g) return null;
  const pg = pages[g.p];
  const x = before ? Math.max(0, g.x - 4) : Math.min(pg.width - 3, g.x + g.w + 1);
  return { page: g.p + 1, change, kind: 'gap', x: x / pg.width, y: g.y / pg.height, w: 3 / pg.width, h: g.h / pg.height };
}

function sideOf(layout: Layout | string, units: Array<Unit | null>, diffs: BlockDiff[], side: 'old' | 'new'): VisualSide | { why: string } {
  if (typeof layout === 'string') return { why: layout };
  // 글자층이 없는 PDF(스캔본)는 쪽은 그려도 칠할 자리를 못 찾는다
  if (!layout.glyphs.length) {
    // 글이 하나도 없는 빈 한글 문서는 칠할 글자가 없을 뿐 쪽은 그대로 보인다 ("스캔한 PDF" 안내가 나왔다)
    if (!layout.pdf && units.every((u) => !u?.chars.length)) return { pages: layout.pages, marks: [] };
    return { why: '글자 정보가 없는 문서(스캔한 PDF 등)라 바뀐 곳을 쪽 위에 칠할 수 없습니다. 대조표로 보세요.' };
  }
  const { hit, after: starts, first, insAt } = alignSide(units, layout.glyphs);
  const own = side === 'old' ? 'del' : 'add';
  const marks = marksOf(hit, layout.glyphs, layout.pages, own);
  const other = side === 'old' ? 'added' : 'removed';
  diffs.forEach((d, k) => {
    // 블록 안에서 다른 쪽에만 낱말을 넣은(뺀) 바뀜: 이쪽은 들어갈 자리 막대
    const at = d.type === 'modified' ? insAt[k] : null;
    const m = d.type === other ? gapMark(starts[k], layout.glyphs, layout.pages, k)
      : at ? gapMark(at.g, layout.glyphs, layout.pages, k, at.before) : null;
    if (m) marks.push(m);
  });
  // 그림 블록은 글자가 없어 상자·쪽을 못 잡았다(그림만 바뀐 곳이 목록에 쪽 자리 없이 나왔다): 앞 블록의 마지막 글자 뒤, 다음 블록의 첫 글자 앞에
  // 그린 쪽 그림을 차례로 맞춘다 (같은 글자 뒤에 그림 블록이 여럿이면 n 번째 블록이 n 번째 그림. 그 사이에 없으면 짚지 않는다:
  // 끝을 두지 않으면 다음 블록의 그림이나 다음 쪽 머리말 그림을 짚었다)
  const next: number[] = [];
  for (let k = units.length - 1, bound = Infinity; k >= 0; k--) { next[k] = bound; if (first[k] >= 0) bound = first[k]; }
  const n = new Map<number, number>();
  diffs.forEach((d, k) => {
    if ((side === 'old' ? d.before : d.after)?.type !== 'image') return;
    const i = n.get(starts[k]) ?? 0;
    n.set(starts[k], i + 1);
    if (d.type === 'unchanged') return;
    const box = layout.images?.filter((b) => b.seq > starts[k] && b.seq <= next[k])[i];
    if (!box) return;
    const pg = layout.pages[box.p];
    marks.push({ page: box.p + 1, change: k, kind: own, x: box.x / pg.width, y: box.y / pg.height, w: box.w / pg.width, h: box.h / pg.height });
  });
  return { pages: layout.pages, marks };
}

/** 목록에 보낼 두 글: 앞뒤 같은 부분을 앞뒤 40자만 남기고 줄여서 바뀐 곳이 늘 들어가게 (화면이 이 글로 다시 낱말 차이를 낸다) */
export function snippets(a: string, b: string, ctx = 40, max = 240): [string, string] {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const cut = (x: string) => {
    const from = Math.max(0, p - ctx);
    const to = Math.max(from, x.length - Math.max(0, s - ctx));
    let mid = x.slice(from, to);
    if (mid.length > max) mid = `${mid.slice(0, max)}…`;
    return `${from > 0 ? '…' : ''}${mid}${to < x.length && !mid.endsWith('…') ? '…' : ''}`;
  };
  return [cut(a), cut(b)];
}

export async function compareVisual(p: { old_path: string; new_path: string }, signal?: AbortSignal): Promise<CompareVisualResult> {
  const diff = await diffFiles(p.old_path, p.new_path, signal);
  sendProgress({ current: 1, total: 3, message: '두 문서 쪽 모양 읽는 중' });
  const [oldLayout, newLayout] = await Promise.all([layoutOf(p.old_path, signal), layoutOf(p.new_path, signal)]);
  signal?.throwIfAborted();
  sendProgress({ current: 2, total: 3, message: '바뀐 곳 자리 찾는 중' });

  const oldUnits: Array<Unit | null> = [];
  const newUnits: Array<Unit | null> = [];
  for (const d of diff.diffs) {
    const a = alignText(d.before);
    const b = alignText(d.after);
    // 링크 목적지와 첨자는 쪽 글자에 표시되지 않는다. 표시 글자가 같으면 해당 블록 위치를 표시한다.
    if (d.type === 'modified' && a !== b) {
      const w = wordDiff(a, b);
      const uo = unitOf(w.old);
      const un = unitOf(w.new);
      oldUnits.push(withInsert(uo, un));
      newUnits.push(withInsert(un, uo));
    } else {
      const changed = d.type !== 'unchanged';
      oldUnits.push(d.before ? unitOf([{ text: a, changed }]) : null);
      newUnits.push(d.after ? unitOf([{ text: b, changed }]) : null);
    }
  }
  const oldSide = sideOf(oldLayout, oldUnits, diff.diffs, 'old');
  const newSide = sideOf(newLayout, newUnits, diff.diffs, 'new');

  const rows = compareRows(diff.diffs);
  const firstMark = (s: VisualSide | { why: string }, k: number) => ('marks' in s ? s.marks.find((m) => m.change === k) : undefined);
  const changes: VisualChange[] = [];
  diff.diffs.forEach((d, k) => {
    if (d.type === 'unchanged') return;
    const o = firstMark(oldSide, k);
    const n = firstMark(newSide, k);
    const old = blockText(d.before);
    // 그림만 바뀐 곳은 대조표와 같은 말로 ("[그림] → [그림]" 으로 나와 무엇이 바뀌었는지 안 보였다)
    const neu = imageChanged(d) ? '[그림 바뀜]' : blockText(d.after, d.before);
    if (!old && !neu) return;
    const [so, sn] = d.type === 'modified' ? snippets(old, neu) : [snippets(old, '')[0], snippets('', neu)[1]];
    changes.push({ id: k, type: d.type as VisualChange['type'], old: so, new: sn, ...(o ? { old_page: o.page, old_y: o.y } : {}), ...(n ? { new_page: n.page, new_y: n.y } : {}) });
  });
  return {
    stats: diff.stats,
    rows,
    changes,
    old: 'marks' in oldSide ? oldSide : null,
    new: 'marks' in newSide ? newSide : null,
    ...('why' in oldSide ? { old_why: oldSide.why } : {}),
    ...('why' in newSide ? { new_why: newSide.why } : {}),
  };
}

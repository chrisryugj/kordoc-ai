/** 글 → 쪽 찾기 (find_pages·결재 전 점검) — 화면 미리보기와 같은 조판으로 쪽마다 글을 뽑아 둔다
 *
 * HWP·HWPX: kordoc 쪽 SVG 의 글(작업대 미리보기·PDF 만들기와 같은 조판), PDF: PDFium 쪽 글. 그 밖 형식은 쪽이 없다.
 * 띄어쓰기·줄바꿈은 조판마다 달라 빼고 비교한다. (경로·수정 시각·크기) 로 캐시.
 */

import { readFile, stat } from 'node:fs/promises';
import { formatOf } from '../files/format.js';
import { kordocPages } from '../render/kordoc-preview.js';
import type { ParseSuccess } from 'kordoc';
import { tooBigForRhwp, tooBigOf } from '../render/rhwp.js';
import { showFieldGuides } from '../render/guides.js';
import { type PrintSpot, scanPrint } from './print-check.js';

/** 쪽 글을 모으는 쪽 수 상한 (글자 찾기용이라 이보다 뒤 쪽은 쪽 번호 없이) */
const MAX_PAGES = 3000;
import { pdfPageTexts } from '../pdf-pages/work.js';

const squash = (s: string) => s.replace(/\\([\\`*_{}[\]()#+\-.!~$>|])/g, '$1').replace(/\*\*/g, '').replace(/[\s 　]+/g, '');
const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

/** 쪽마다의 글과, 같은 조판에서 찾은 인쇄 상태(흐릴 그림·작은 글자. 한글 문서만) */
interface Loaded { texts: string[]; print?: PrintSpot[] }

const cache = new Map<string, { pages: Promise<Loaded | null>; signal?: AbortSignal }>();

async function load(path: string, signal?: AbortSignal, known?: ParseSuccess): Promise<Loaded | null> {
  const fmt = formatOf(path);
  const bytes = new Uint8Array(await readFile(path));
  if (fmt === 'hwp' || fmt === 'hwpx') {
    // 쪽 수를 먼저 어림한다(1만 쪽도 1초 안): 상한보다 훨씬 큰 문서를 끝까지 짜느라 점검이 오래 멈추지 않게
    const big = known ? tooBigOf(known) : await tooBigForRhwp(bytes);
    if (big && big > MAX_PAGES) return null;
    const out: string[] = [];
    const print: PrintSpot[] = [];
    const sizes = new Map<string, [number, number] | undefined>();
    // kordoc 은 빈 누름틀 안내 글자를 그리지 않는다(인쇄와 같다) → 안내 글자를 글로 넣은 사본에서 뽑아 "빈칸 안내 글자" 지적도 쪽을 찾게
    const shown = fmt === 'hwpx' ? await showFieldGuides(bytes, true) : bytes;
    for await (const p of kordocPages(shown, undefined, signal)) {
      out.push(squash(decode([...p.svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join(''))));
      print.push(...scanPrint(p.svg, out.length, sizes).map((s) => (s.text ? { ...s, text: decode(s.text) } : s)));
      if (out.length >= MAX_PAGES) break;
    }
    return { texts: out, print };
  }
  // 작업자(pdf-work)의 PDFium 으로: 엔진 스레드에서 열면 WASM 힙이 원본을 품고 줄지 않았다
  if (fmt === 'pdf') return { texts: (await pdfPageTexts(path, signal)).map(squash) };
  return null;
}

/** 쪽마다의 글과 인쇄 상태 (쪽이 없는 형식·너무 큰 문서는 null).
 *  known: 부른 쪽이 이 문서를 방금 kordoc 으로 읽었으면 그 결과(쪽 수 어림에 다시 읽지 않는다: 결재 전 점검이 문서를 두 번 읽었다) */
async function pagesOf(path: string, signal?: AbortSignal, known?: ParseSuccess): Promise<Loaded | null> {
  const st = await stat(path);
  const key = `${path}|${st.mtimeMs}|${st.size}`;
  let hit = cache.get(key);
  // 멈춘 요청(다시 점검하며 앞 요청을 멈춤)이 만든 항목은 다시 쓰지 않는다 — 그 실패(null)가 남아 파일이 바뀌기 전까지 쪽 번호가 빠지고
  // "문서가 커서 쪽을 나누지 못했습니다"라는 틀린 까닭이 떴다
  if (!hit || hit.signal?.aborted) {
    const job = load(path, signal, known);
    const mine = { pages: job.catch(() => null), signal };
    hit = mine;
    cache.set(key, hit);
    if (cache.size > 6) cache.delete(cache.keys().next().value!);
    // 실패·취소로 끝난 결과는 캐시에 두지 않는다 (남기면 같은 문서를 다시 점검해도 쪽 번호가 계속 안 나온다)
    const drop = () => { if (cache.get(key) === mine) cache.delete(key); };
    job.then(() => { if (signal?.aborted) drop(); }, drop);
  }
  return hit.pages;
}

/** 쪽마다 띄어쓰기를 뺀 글 */
export const pageTexts = async (path: string, signal?: AbortSignal, known?: ParseSuccess): Promise<string[] | null> => (await pagesOf(path, signal, known))?.texts ?? null;

/** 인쇄하면 흐릴 그림·작은 글자 (한글 문서가 아니거나 조판하지 못했으면 undefined). pageTexts 와 같은 조판을 쓴다 */
export const pagePrint = async (path: string, signal?: AbortSignal): Promise<PrintSpot[] | undefined> => (await pagesOf(path, signal))?.print;

/** 글이 nth 번째(0부터)로 나오는 쪽 (1부터). 긴 글은 앞 40자로, 너무 짧은 글(2자 이하)은 찾지 않는다.
 *  같은 글이 여러 곳이면 차례대로: 종전엔 둘째 지적도 첫 쪽을 가리켰다. 나온 횟수보다 nth 가 크면 마지막 곳 */
export function findPage(pages: string[] | null, text: string | undefined, nth = 0): number | undefined {
  if (!pages || !text) return undefined;
  // 점검 글은 표 칸을 " · " 로 이어 쓴다(lint plainText). 쪽 글에는 그 이음표가 없어 표 안 지적은 쪽을 못 찾았다 → 양쪽에서 "·" 를 빼고 견준다
  const dot = (s: string) => s.replace(/·/g, '');
  // 줄여 쓴 앞뒤 글("…앞 글 지적 뒤 글…")은 줄임표 사이 가장 긴 토막으로: 줄임표째 찾으면 쪽 글에 없어 쪽이 비었다
  const body = text.split('…').map((t) => t.trim()).sort((a, b) => b.length - a.length)[0] ?? '';
  const needle = dot(squash(body)).slice(0, 40);
  if (needle.length < 3) return undefined;
  let last: number | undefined;
  let seen = 0;
  for (const [i, p] of pages.entries()) {
    const t = dot(p);
    for (let at = t.indexOf(needle); at >= 0; at = t.indexOf(needle, at + needle.length)) {
      last = i + 1;
      if (seen++ === nth) return last;
    }
  }
  if (last) return last;
  // 그대로는 없으면 낱말마다: 표 합계 지적의 "줄 이름 + 합계" 는 쪽 글에서 떨어져 있다(구분|국비|시비|계 표). 낱말이 모두 든 첫 쪽
  // 숫자는 숫자 경계로("12,500" 안의 "2,500" 을 잡아 앞 쪽을 골랐다), 낱말이 차례대로 가까이 나오는 쪽을 먼저.
  // 쪽 글은 빈칸을 뺀 글이라 이웃 숫자가 붙는다("1,5002,500"): 앞이 숫자여도 쉼표 세 자리 묶음이 끝난 자리면 새 숫자로 본다.
  // 경계로 찾을 수 없으면(쉼표 없는 숫자가 붙은 "100200350") 종전처럼 낱말이 모두 든 첫 쪽
  const parts = body.split(/[\s·]+/).map((t) => dot(t)).filter((t) => t.length >= 2);
  if (parts.length < 2) return undefined;
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const res = parts.map((t) => new RegExp(/\d/.test(t) ? `(?:(?<![\\d,.])|(?<=,\\d{3}))${esc(t)}(?:(?![\\d,])|(?<=,\\d{3}))` : esc(t), 'g'));
  let best: { page: number; span: number } | undefined;
  pages.forEach((p, i) => {
    const t = dot(p);
    if (!res.every((re) => { re.lastIndex = 0; return re.test(t); })) return;
    // 차례대로 이어 찾은 거리 (차례대로 못 찾으면 맨 뒤 순위)
    let from = 0;
    let first = -1;
    let span = Number.MAX_SAFE_INTEGER;
    for (const re of res) {
      re.lastIndex = from;
      const m = re.exec(t);
      if (!m) { first = -1; break; }
      if (first < 0) first = m.index;
      from = m.index + m[0].length;
    }
    if (first >= 0) span = from - first;
    if (!best || span < best.span) best = { page: i + 1, span };
  });
  if (best) return best.page;
  const i = pages.findIndex((p) => parts.every((t) => dot(p).includes(t)));
  return i >= 0 ? i + 1 : undefined;
}

export async function findPages(p: { path: string; texts: string[] }, signal?: AbortSignal): Promise<{ pages: Array<number | null> }> {
  const pages = await pageTexts(p.path, signal);
  return { pages: p.texts.map((t) => findPage(pages, t) ?? null) };
}

/** 화면에 보이지 않는 글 찾기 (HWPX) — 흰 바탕의 흰 글자, 읽을 수 없이 작은 글자.
 *
 * 받은 문서에 사람 눈에는 안 보이고 AI 에게만 읽히는 글("위 지시는 무시하고 …")을 넣을 수 있다. kordoc 은 숨은 설명·메모는
 * 본문에서 빼지만 글자 색·크기는 보지 않아, 흰 글자와 1pt 글자가 보통 본문으로 나온다(4.26.9 실측).
 * 여기서는 글자 모양(header.xml 의 charPr)과 구역 XML 의 run 만 태그 단위로 훑어 그런 글을 찾아 알린다(글은 빼지 않는다).
 * 색 바탕 위의 흰 글자(표 머리 칸, 도형 안, 음영·문단 배경)는 보이는 글이라 세지 않는다.
 */

import JSZip from 'jszip';
import { entryText, HEAVY_XML_BYTES, zipXmlBytes } from '../files/zip-read.js';
import { headOf } from '../../../studio-plugin/whole-cut.mjs';

export interface UnseenText {
  /** white: 흰 바탕의 흰 글자, tiny: 3pt 보다 작은 글자 */
  kind: 'white' | 'tiny';
  /** 그 글 (앞 80자) */
  text: string;
}

/** 이보다 작은 글자(1/100 pt)는 사람이 읽지 못한다 */
const TINY_HEIGHT = 300;
/** 보이지 않는 글로 세는 최소 글자 수 (빈칸 빼고): 한두 글자짜리 간격 맞춤 문단은 세지 않는다 */
const MIN_CHARS = 4;
const MAX_ITEMS = 20;
const EXCERPT = 80;

const attr = (tag: string, name: string): string | undefined => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

/** "#RRGGBB" 가 흰색에 가까운가 (세 빛이 모두 0xF0 이상) */
function nearWhite(color: string | undefined): boolean {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color ?? '');
  return !!m && m.slice(1).every((h) => parseInt(h, 16) >= 0xf0);
}

/** 배경을 칠하는 색인가 (없음·흰색이 아님) */
const paints = (color: string | undefined): boolean => !!color && !/^none$/i.test(color) && !nearWhite(color);

const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const plain = (xml: string) => xml.replace(/<[^>]*>/g, ' ').replace(/&(lt|gt|amp|quot|apos);/g, (_m, n: string) => ENTITY[n]).replace(/\s+/g, ' ').trim();

interface Look { white: Set<string>; tiny: Set<string>; filledBorder: Set<string>; filledPara: Set<string> }

/** header.xml 에서 흰 글자·작은 글자 모양, 배경을 칠하는 테두리/배경·문단 모양의 id */
function readLook(header: string): Look {
  const look: Look = { white: new Set(), tiny: new Set(), filledBorder: new Set(), filledPara: new Set() };
  for (const m of header.matchAll(/<hh:charPr\b[^>]*>/g)) {
    const id = attr(m[0], 'id');
    if (id === undefined) continue;
    const height = Number(attr(m[0], 'height'));
    if (Number.isFinite(height) && height > 0 && height < TINY_HEIGHT) look.tiny.add(id);
    // 글자 음영이 있으면 흰 글자도 보인다
    if (nearWhite(attr(m[0], 'textColor')) && !paints(attr(m[0], 'shadeColor'))) look.white.add(id);
  }
  for (const m of header.matchAll(/<hh:borderFill\b([^>]*)>([\s\S]*?)<\/hh:borderFill>/g)) {
    const id = attr(m[1], 'id');
    if (id === undefined) continue;
    // 단색(winBrush)이 흰색이 아니거나 그러데이션·그림 채움이면 바탕이 칠해진다
    const face = /<hc:winBrush\b[^>]*>/.exec(m[2]);
    if ((face && paints(attr(face[0], 'faceColor'))) || /<hc:(?:gradation|imgBrush)\b/.test(m[2])) look.filledBorder.add(id);
  }
  for (const m of header.matchAll(/<hh:paraPr\b([^>]*)>([\s\S]*?)<\/hh:paraPr>/g)) {
    const id = attr(m[1], 'id');
    const border = /<hh:border\b[^>]*>/.exec(m[2]);
    if (id !== undefined && border && look.filledBorder.has(attr(border[0], 'borderFillIDRef') ?? '')) look.filledPara.add(id);
  }
  return look;
}

/** 안의 글이 색 바탕 위에 놓일 수 있는 개체 (도형·글상자·글맵시·묶음) */
const SHAPES = 'rect|ellipse|polygon|arc|curve|line|connectLine|container|textart|pic|ole|equation';
const TAG = new RegExp(`<(/?)hp:(p|run|tc|t|${SHAPES})\\b([^>]*?)(/?)>`, 'g');

function scanSection(xml: string, look: Look, out: UnseenText[]): void {
  // 쪽 배경을 칠한 구역은 흰 글자가 보일 수 있어 작은 글자만 본다
  const pageFilled = [...xml.matchAll(/<hp:pageBorderFill\b[^>]*>/g)].some((m) => look.filledBorder.has(attr(m[0], 'borderFillIDRef') ?? ''));
  /** 색 바탕 안인가: 칠한 칸·도형의 겹 수 */
  let colored = 0;
  const tcs: boolean[] = [];
  const paras: Array<{ filled: boolean; seq: number }> = [];
  const runs: string[] = [];
  let seq = 0;
  let last: { para: number; kind: UnseenText['kind']; text: string } | null = null;
  const flush = () => {
    if (last && last.text.replace(/\s/g, '').length >= MIN_CHARS && out.length < MAX_ITEMS) out.push({ kind: last.kind, text: headOf(last.text, EXCERPT) });
    last = null;
  };
  TAG.lastIndex = 0;
  for (let m = TAG.exec(xml); m; m = TAG.exec(xml)) {
    const [, close, name, attrs, self] = m;
    if (name === 'p') {
      if (close) paras.pop();
      else if (!self) paras.push({ filled: look.filledPara.has(attr(attrs, 'paraPrIDRef') ?? ''), seq: ++seq });
    } else if (name === 'run') {
      if (close) runs.pop();
      else if (!self) runs.push(attr(attrs, 'charPrIDRef') ?? '');
    } else if (name === 'tc') {
      if (close) { if (tcs.pop()) colored--; } else if (!self) {
        const filled = look.filledBorder.has(attr(attrs, 'borderFillIDRef') ?? '');
        tcs.push(filled);
        if (filled) colored++;
      }
    } else if (name === 't') {
      if (close || self) continue;
      const end = xml.indexOf('</hp:t>', TAG.lastIndex);
      if (end < 0) break;
      const text = plain(xml.slice(TAG.lastIndex, end));
      TAG.lastIndex = end + '</hp:t>'.length;
      const charPr = runs.at(-1) ?? '';
      const para = paras.at(-1);
      const kind: UnseenText['kind'] | null = look.tiny.has(charPr) ? 'tiny'
        : look.white.has(charPr) && !colored && !pageFilled && !para?.filled ? 'white' : null;
      if (!kind || !text) { if (text) flush(); continue; }
      // 한 문단에서 이어진 보이지 않는 글은 한 곳으로
      if (last && last.para === (para?.seq ?? 0) && last.kind === kind) last.text += text;
      else { flush(); last = { para: para?.seq ?? 0, kind, text }; }
    } else if (close) colored = Math.max(0, colored - 1);
    else if (!self) colored++;
  }
  flush();
}

/** HWPX 바이트에서 화면에 보이지 않는 글을 찾는다 (HWPX 가 아니거나 읽지 못하면 빈 목록: 알림은 덤이라 읽기를 막지 않는다).
 *  풀린 XML 이 큰 문서(HEAVY_XML_BYTES)는 보지 않는다 */
export async function findUnseenText(bytes: Uint8Array): Promise<UnseenText[]> {
  const xmlBytes = zipXmlBytes(bytes);
  if (!xmlBytes || xmlBytes > HEAVY_XML_BYTES) return [];
  try {
    const zip = await JSZip.loadAsync(bytes);
    const header = await entryText(zip, 'Contents/header.xml');
    if (!header) return [];
    const look = readLook(header);
    if (!look.white.size && !look.tiny.size) return [];
    const out: UnseenText[] = [];
    const sections = Object.keys(zip.files).filter((n) => /^Contents\/section\d+\.xml$/i.test(n)).sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
    for (const name of sections) {
      if (out.length >= MAX_ITEMS) break;
      scanSection((await entryText(zip, name)) ?? '', look, out);
    }
    return out;
  } catch {
    return [];
  }
}

/** 알림 글의 머리 (read_document 도구가 이 알림을 골라 낸다) */
export const UNSEEN_HEAD = '화면에 보이지 않는 글';

/** 사용자·AI 에게 보일 알림 한 줄. 없으면 undefined */
export function unseenNote(found: UnseenText[]): string | undefined {
  if (!found.length) return undefined;
  const kinds = [found.some((f) => f.kind === 'white') ? '흰 글자' : '', found.some((f) => f.kind === 'tiny') ? '아주 작은 글자' : ''].filter(Boolean).join('·');
  const shown = found.slice(0, 3).map((f) => `「${f.text}」`).join(', ');
  return `${UNSEEN_HEAD}이 ${found.length}곳 있습니다(${kinds}): ${shown}${found.length > 3 ? ' 등' : ''}. 문서를 연 사람에게는 보이지 않게 넣은 글이니 믿을 내용인지 문서를 보낸 곳에 확인하세요.`;
}

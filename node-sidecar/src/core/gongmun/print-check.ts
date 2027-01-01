/** 인쇄 상태 점검 (결재 전 점검) — 쪽 SVG 에서 인쇄하면 흐릴 그림과 읽기 어려운 작은 글자를 찾는다
 *
 * 쪽 글을 뽑는 조판(pages.ts)을 같이 쓴다. 그림은 놓인 크기(pt)와 원본 픽셀 수로 인쇄 해상도를 계산한다.
 * 실제 한글 문서 1,020개의 그림 2,624장으로 정한 기준:
 * - 96dpi 는 화면 갈무리를 제 크기로 넣은 값이라 문서의 15%가 걸린다 → 제 크기보다 20% 넘게 늘려 넣은 것만(80dpi 아래)
 * - 공공누리 표시·기관 로고(95×33pt, 72dpi)는 어디에나 있다 → 본문에 쓰인 크기(약 5×3cm 이상)만
 * - 1×1·8×8 픽셀은 색을 채운 바탕이다 → 가로·세로 40픽셀부터
 * 3pt 아래 글자는 숨긴 글 알림(converter/unseen.ts)의 몫이라 보지 않는다.
 */

import type { LintFinding } from '../../types/rpc-contract.js';

export interface PrintSpot {
  kind: 'picture' | 'small';
  page: number;
  /** picture: 같은 그림(머리말 등)은 처음 나온 쪽 하나만 */
  id?: string;
  px?: [number, number];
  cm?: [number, number];
  dpi?: number;
  /** small: 글자 크기(pt)와 그 글 */
  size?: number;
  text?: string;
}

const MIN_DPI = 80;
const MIN_W = 140;
const MIN_H = 85;
const MIN_PX = 40;
const SMALL = 6;
const TINY = 3;
/** 작은 글자로 알릴 최소 글자 수 (한 쪽, 빈칸 빼고) */
const SMALL_CHARS = 10;
const MAX_ITEMS = 5;

/** 그림 머리에서 픽셀 수를 읽는다 (PNG·JPEG·GIF·BMP. 그 밖은 벡터이거나 알 수 없어 보지 않는다) */
export function pixelSize(b: Buffer): [number, number] | undefined {
  if (b.length < 26) return undefined;
  if (b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b.toString('latin1', 0, 3) === 'GIF') return [b.readUInt16LE(6), b.readUInt16LE(8)];
  if (b.toString('latin1', 0, 2) === 'BM') return [Math.abs(b.readInt32LE(18)), Math.abs(b.readInt32LE(22))];
  if (b.readUInt16BE(0) !== 0xffd8) return undefined;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return undefined;
    const m = b[i + 1];
    if (m === 0xff) i++;
    else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    else i += 2 + b.readUInt16BE(i + 2);
  }
  return undefined;
}

/** 심볼에 든 그림의 픽셀 수 */
function symbolSize(svg: string, id: string): [number, number] | undefined {
  const at = svg.indexOf(`<symbol id="${id}"`);
  const from = at < 0 ? -1 : svg.indexOf('base64,', at);
  const end = at < 0 ? -1 : svg.indexOf('</symbol>', at);
  if (from < 0 || from > end) return undefined;
  return pixelSize(Buffer.from(svg.slice(from + 7, svg.indexOf('"', from)), 'base64'));
}

/** at 자리를 감싼 <g transform> 의 배율 (묶음 개체는 안쪽 그림을 줄이거나 늘려 그린다) */
function scaleAt(svg: string, at: number): number {
  const open: number[] = [];
  for (const m of svg.slice(0, at).matchAll(/<g\b([^>]*)>|<\/g>/g)) {
    if (m[0] === '</g>') { open.pop(); continue; }
    if (m[0].endsWith('/>')) continue;
    const v = /matrix\(([^)]*)\)/.exec(m[1])?.[1].trim().split(/[\s,]+/).map(Number);
    open.push(v ? Math.sqrt(Math.abs(v[0] * v[3] - v[1] * v[2])) : 1);
  }
  return open.reduce((a, b) => a * b, 1);
}

const USE = /(<svg\b[^>]*>)?<use href="#(\w+)"[^>]*? width="([\d.]+)" height="([\d.]+)"\/>/g;
const num = (tag: string, name: string): number => Number(new RegExp(` ${name}="([\\d.]+)"`).exec(tag)?.[1]);

/** 한 쪽에서 찾는다. sizes: 그림 번호마다 읽어 둔 픽셀 수(쪽마다 되풀이되는 그림을 다시 풀지 않게 부른 쪽이 들고 있는다) */
export function scanPrint(svg: string, page: number, sizes: Map<string, [number, number] | undefined>): PrintSpot[] {
  const out: PrintSpot[] = [];
  for (const m of svg.matchAll(USE)) {
    let [w, h] = [Number(m[3]), Number(m[4])];
    let [partW, partH] = [1, 1];
    // 자른 그림: 바깥 svg 가 놓인 크기, viewBox 가 그림에서 보이는 부분
    const box = m[1] && / viewBox="([^"]*)"/.exec(m[1])?.[1].split(' ').map(Number);
    if (m[1] && box) {
      [partW, partH] = [box[2] / w, box[3] / h];
      [w, h] = [num(m[1], 'width'), num(m[1], 'height')];
    }
    if (!(w >= MIN_W && h >= MIN_H)) continue;
    if (!sizes.has(m[2])) sizes.set(m[2], symbolSize(svg, m[2]));
    const px = sizes.get(m[2]);
    if (!px || px[0] < MIN_PX || px[1] < MIN_PX) continue;
    const dpiOf = (k: number) => Math.max((px[0] * partW) / (w * k), (px[1] * partH) / (h * k)) * 72;
    if (dpiOf(1) >= MIN_DPI) continue;
    const k = scaleAt(svg, m.index);
    if (dpiOf(k) >= MIN_DPI || w * k < MIN_W || h * k < MIN_H) continue;
    out.push({ kind: 'picture', page, id: m[2], px: [Math.round(px[0] * partW), Math.round(px[1] * partH)], cm: [(w * k * 2.54) / 72, (h * k * 2.54) / 72], dpi: Math.floor(dpiOf(k)) });
  }
  // 첨자·각주 번호는 본문 글자보다 작은 것이 정상이라, 글이 있는 조각만 센다
  let size = SMALL;
  let chars = 0;
  let text = '';
  for (const m of svg.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)) {
    const v = /matrix\(([^)]*)\)/.exec(m[1])?.[1].trim().split(/[\s,]+/).map(Number);
    const pt = num(m[1], 'font-size') * (v ? Math.abs(v[3]) : 1);
    if (!(pt > TINY && pt < SMALL) || !/[가-힣A-Za-z]{2}/.test(m[2])) continue;
    chars += m[2].replace(/\s/g, '').length;
    size = Math.min(size, pt);
    if (text.length < 40) text += `${text ? ' ' : ''}${m[2].trim()}`;
  }
  if (chars >= SMALL_CHARS) out.push({ kind: 'small', page, size, text });
  return out;
}

const cm = (v: number) => v.toFixed(1).replace(/\.0$/, '');

/** 화면에 보일 지적 (그림·작은 글자마다 앞에서 5곳, 나머지는 한 줄로) */
export function printFindings(spots: PrintSpot[]): LintFinding[] {
  const out: LintFinding[] = [];
  const seen = new Set<string>();
  const pictures = spots.filter((s) => s.kind === 'picture' && !seen.has(s.id!) && seen.add(s.id!));
  const small = spots.filter((s) => s.kind === 'small');
  const base = { category: '인쇄 상태' } as const;
  for (const s of pictures.slice(0, MAX_ITEMS)) {
    out.push({
      ...base, rule: 'PRINT_PICTURE', severity: 'warning', page: s.page,
      message: `${s.px![0]}×${s.px![1]}픽셀 그림을 ${cm(s.cm![0])}×${cm(s.cm![1])}cm로 늘려 넣어 인쇄하면 흐리게 나옵니다(${s.dpi}dpi). 더 큰 원본 그림으로 바꿔 넣으세요.`,
    });
  }
  if (pictures.length > MAX_ITEMS) out.push({ ...base, rule: 'PRINT_PICTURE', severity: 'warning', message: `그 밖에 인쇄하면 흐리게 나올 그림이 ${pictures.length - MAX_ITEMS}장 더 있습니다.` });
  for (const s of small.slice(0, MAX_ITEMS)) {
    out.push({
      ...base, rule: 'PRINT_SMALL_TEXT', severity: 'info', page: s.page, context: s.text,
      message: `글자가 ${cm(s.size!)}pt로 작아 인쇄하면 읽기 어렵습니다. 받는 사람이 읽어야 할 내용이면 글자를 키우세요.`,
    });
  }
  if (small.length > MAX_ITEMS) out.push({ ...base, rule: 'PRINT_SMALL_TEXT', severity: 'info', message: `그 밖에 6pt보다 작은 글자가 있는 쪽이 ${small.length - MAX_ITEMS}쪽 더 있습니다.` });
  return out;
}

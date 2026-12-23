/** 문서 비교 — compare(신구대조 행 + HTML·MD·XLSX 내보내기) · compare_hwpx(신·구조문대비표 한글 문서)
 *
 * kordoc compare 는 교차 포맷(HWP ↔ HWPX ↔ PDF …) 블록 비교. 화면용 행은 바뀐 곳 위주로 줄이고
 * (안 바뀐 블록은 바뀐 곳 앞뒤 1개씩만), 바뀐 행은 어절 단위로 다른 곳을 짚는다.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { blocksToMarkdown, diffBlocks, markdownToHwpx, parse, type BlockDiff, type DiffResult, type IRBlock, type IRCell } from 'kordoc';
import type { CompareResult } from '../../types/rpc-contract.js';
import { sendProgress } from '../../infra/progress.js';
import { registerJob, runJob } from '../../infra/worker.js';
import { unmarkIr, unmarkMd } from '../converter/marks.js';
import { buildXlsx } from '../excel/xlsx.js';
import { outputFile, stemOf } from '../output/index.js';
import { parseFailure } from '../errors.js';
import { zipXmlBytes } from '../files/zip-read.js';
import { writeClaimed } from '../files/io.js';

type Row = CompareResult['rows'][number];
interface Seg { text: string; changed: boolean }

/** 표 칸 속 그림 표지(파일 이름): 이름만 다른 같은 그림이 "바뀜"으로 나왔다 */
const IMAGE_MARK = /!\[[^\]]*\]\([^)]*\)|!image\s*\([^)]*\)/g;

export const INLINE_LINK = /(?<![!\\])\[([^\]]*)\]\(((?:https?:|mailto:|tel:)[^)]*)\)/gi;

/** 밑줄과 각주 별표의 장식은 무시하되 수식 첨자와 링크 목적지는 대조표에도 남긴다.
 *  md: 블록을 마크다운으로 바꾼 글(blocksToMarkdown). 블록 글(IR)은 표기가 "\$"·"\<sup>" 꼴뿐이라 마크다운처럼 풀면
 *  "\\192.168.0.5\총무과" 가 "\192.168.0.5\총무과", "C:\_work\(3).hwp" 가 "C:_work(3).hwp" 로 보였다 */
const plain = (t: string, md = false) => (md ? unmarkMd : unmarkIr)(t
  .replace(/(?<!\\)<\/?u>/g, '')
  .replace(/(?<!\\)<sup>\*<\/sup>/g, '*')
  .replace(/(?<!\\)<sup>/g, '^(').replace(/(?<!\\)<sub>/g, '_(').replace(/(?<!\\)<\/su[pb]>/g, ')')
  .replace(INLINE_LINK,
    (_, label, url) => url === 'http://' + label || url === label ? label : label + ' (' + url + ')'));

/** 칸 속 가운뎃점과 칸 경계를 구분한다. 병합 범위는 첫 칸에 표시한다.
 *  before(옛 표)를 주면 칸 안 그림 바이트가 달라진 칸의 그림 표지를 "[그림 바뀜]"으로 (사진만 바꾼 칸이 양쪽 같은 글로 나왔다) */
function tableText(t: NonNullable<IRBlock['table']>, before?: IRBlock['table']): string {
  const was = before ? alignRows(before.cells, t.cells) : [];
  return t.cells.map((row, r) => row.map((c, k) => {
    const merge = c.rowSpan > 1 || c.colSpan > 1 ? '[병합 ' + c.rowSpan + '행 ' + c.colSpan + '열] ' : '';
    const sig = before ? cellImages(c.blocks) : '';
    // 줄을 맞춘 옛 줄의 같은 칸과 견준다. 새로 넣은 줄(맞는 옛 줄 없음)의 그림은 바뀐 것이 아니다
    const old = was[r];
    const swapped = !!before && old !== undefined && sig !== cellImages(before.cells[old]?.[k]?.blocks);
    let text = plain(c.text.replace(IMAGE_MARK, swapped ? '[그림 바뀜]' : '[그림]')).replace(/\s*\n\s*/g, ' ');
    if (swapped && sig && !text.includes('[그림 바뀜]')) text = (text ? text + ' ' : '') + '[그림 바뀜]';
    return merge + (text.includes('│') ? '「' + text + '」' : text);
  }).join(' │ ')).join('\n');
}

/** 줄 맞추기 표의 크기 상한(옛 줄 수 × 새 줄 수): 넘으면 같은 차례 줄끼리 */
const MAX_ALIGN_CELLS = 4_000_000;

/** 새 표의 줄마다 맞는 옛 표 줄 번호(없으면 undefined). 칸 글(그림 표지는 이름 없이)이 같은 줄을 차례대로 맞추고(LCS),
 *  맞춘 줄 사이에 남은 줄 수가 양쪽 같으면 그 줄끼리 짝짓는다(글과 사진을 같이 고친 줄).
 *  예전엔 같은 차례 줄끼리 견줘 그림 칸 위에 줄 하나를 넣으면 아래 그림 칸이 모두 "[그림 바뀜]"이었다(64차) */
function alignRows(a: IRCell[][], b: IRCell[][]): Array<number | undefined> {
  if (a.length * b.length > MAX_ALIGN_CELLS) return b.map((_, i) => (i < a.length ? i : undefined));
  const key = (row: IRCell[]) => row.map((c) => normalized(plain((c?.text ?? '').replace(IMAGE_MARK, '[그림]')))).join('\u0001');
  const ka = a.map(key);
  const kb = b.map(key);
  const n = ka.length;
  const m = kb.length;
  // 뒤에서부터 LCS 길이 표 (한 줄 배열로)
  const L = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    L[at(i, j)] = ka[i] === kb[j] ? L[at(i + 1, j + 1)] + 1 : Math.max(L[at(i + 1, j)], L[at(i, j + 1)]);
  }
  const out: Array<number | undefined> = new Array(m).fill(undefined);
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (ka[i] === kb[j]) { pairs.push([i, j]); i++; j++; } else if (L[at(i + 1, j)] >= L[at(i, j + 1)]) i++; else j++;
  }
  pairs.push([n, m]);
  let pi = 0;
  let pj = 0;
  for (const [i, j] of pairs) {
    if (i - pi === j - pj) for (let d = 0; d < i - pi; d++) out[pj + d] = pi + d;
    if (i < n) out[j] = i;
    pi = i + 1;
    pj = j + 1;
  }
  return out;
}

/** 나란히 보기와 파일 대조표에 같은 글을 쓴다. before 는 바뀐 표의 옛 블록(칸 안 그림이 바뀐 칸 표시용) */
export function blockText(b?: IRBlock, before?: IRBlock): string {
  if (!b) return '';
  const note = b.footnoteText?.trim() ? ` [각주: ${plain(b.footnoteText.trim())}]` : '';
  if (b.type === 'paragraph' || b.type === 'heading') return (plain(b.text ?? '') + note).normalize('NFC');
  // 목록 항목은 마크다운 부호("- ") 없이 원본 부호 + 글: 같은 글이 한쪽(PDF)에서만 목록으로 읽히면 "바뀜"으로 나왔다
  if (b.type === 'list' && b.text !== undefined) return (plain(`${b.listMarker ? `${b.listMarker} ` : ''}${b.text}`) + note).normalize('NFC');
  if (b.type === 'image') return '[그림]';
  if (b.type === 'separator') return '';
  if (b.type === 'table' && b.table) return tableText(b.table, before?.type === 'table' ? before.table : undefined).normalize('NFC');
  return (plain(blocksToMarkdown([b]).trim(), true) + note).normalize('NFC');
}

/** 그림 블록의 바이트 지문 (없으면 빈 글) */
const imageSig = (b?: IRBlock): string => (b?.type === 'image' && b.imageData?.data ? createHash('sha1').update(b.imageData.data).digest('hex').slice(0, 16) : '');

/** 칸 안 그림(칸 안 표의 칸까지)의 바이트 지문들. 칸 글의 그림 표지는 이름뿐이라 사진만 바꾼 표가 "같음"이었다 */
function cellImages(blocks?: IRBlock[]): string {
  if (!blocks?.length) return '';
  return blocks.map((b) => (b.type === 'table' && b.table ? b.table.cells.flat().map((c) => cellImages(c.blocks)).filter(Boolean).join(',') : imageSig(b)))
    .filter(Boolean).join(',');
}

/** 같은지 견주는 글: 그림은 바이트 지문까지(그림만 바꾼 문서를 "두 문서 내용이 같습니다"로 냈다) */
const normalized = (t: string) => t.normalize('NFC').replace(/\s+/g, ' ').trim();
const sameText = (b?: IRBlock): string => {
  // 표는 화면용 구분자로 합치면 서로 다른 칸의 같은 글을 가려낼 수 없다
  if (b?.type === 'table' && b.table) {
    const { rows, cols, cells } = b.table;
    return JSON.stringify([rows, cols, cells.map((row) => row.map((c) => [
      c.rowSpan, c.colSpan, normalized(c.text.replace(IMAGE_MARK, '[그림]')), cellImages(c.blocks),
    ]))]);
  }
  const sig = imageSig(b);
  return normalized(blockText(b)) + (sig ? '\u0000' + sig : '');
};

/** 그림이 바뀐 짝인가 (양쪽 모두 그림이고 바이트가 다르다) */
export const imageChanged = (d: BlockDiff): boolean => d.before?.type === 'image' && d.after?.type === 'image' && imageSig(d.before) !== imageSig(d.after);

export function compareRows(diffs: BlockDiff[]): Row[] {
  const all: Row[] = diffs
    .map((d) => ({ type: d.type, old: blockText(d.before), new: imageChanged(d) ? '[그림 바뀜]' : blockText(d.after, d.before) }))
    .filter((r) => r.old || r.new);
  const changed = (r?: Row) => !!r && r.type !== 'unchanged';
  return all.filter((r, i) => changed(r) || changed(all[i - 1]) || changed(all[i + 1]));
}

/** 가운데 두 쪽 블록 수를 곱한 값이 이만큼을 넘으면 기준점으로 잘라 비교한다.
 *  kordoc 은 1e7(약 3,163개씩)을 넘으면 차례대로만 짝짓고, 그 아래에서도 1,000×1,000 짝을 견주는 데 20초 걸렸다(실측) */
// 작은 문서도 기준점으로 자른다: 짧고 비슷한 줄(예산 항목)은 엔진이 내용보다 자리로 짝지어, 한 줄을 옮기면 모든 줄이 "변경"으로 나왔다
const ANCHOR_FROM = 0;
// 빈칸 묶음은 하나로 (HWP 는 "일    시" 의 여러 빈칸·탭을 지키고 HWPX 는 한 칸으로 줄인다): 그대로 견주면 HWP 와 HWPX 판 사이에
// 맞는 문단이 없어 옮긴 문단이 모두 "바뀜"으로 셌다
// 제목·문단은 같은 갈래로: 한 줄을 제목으로 바꾸면 손대지 않은 앞뒤 조문까지 "뺌 + 새로 넣음"으로 나왔다
const blockKey = (b: IRBlock) => `${b.type === 'heading' ? 'paragraph' : b.type}\u0000${sameText(b)}`;

/** 양쪽 가운데에 한 번씩만 나오는 같은 블록 짝 중 차례가 어긋나지 않는 가장 긴 줄 (나눠 비교할 기준점) */
function anchors(ka: string[], kb: string[], i0: number, i1: number, j0: number, j1: number): Array<[number, number]> {
  const once = (keys: string[], from: number, to: number) => {
    const at = new Map<string, number>();
    for (let k = from; k < to; k++) at.set(keys[k], at.has(keys[k]) ? -1 : k);
    return at;
  };
  const inA = once(ka, i0, i1);
  const inB = once(kb, j0, j1);
  const pairs: Array<[number, number]> = [];
  for (const [key, i] of inA) {
    const j = inB.get(key);
    if (i >= 0 && j !== undefined && j >= 0) pairs.push([i, j]);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  // B 차례가 늘어나는 가장 긴 부분열
  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);
  pairs.forEach(([, j], k) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pairs[tails[mid]][1] < j) lo = mid + 1; else hi = mid; }
    if (lo > 0) prev[k] = tails[lo - 1];
    tails[lo] = k;
  });
  const out: Array<[number, number]> = [];
  for (let k = tails.at(-1) ?? -1; k >= 0; k = prev[k]) out.push(pairs[k]);
  return out.reverse();
}

/** kordoc diffBlocks 앞에 같은 블록을 떼어 낸다. 블록이 많으면 kordoc 이 차례대로만 짝지어 문단 하나만 끼워도 뒤가 모두 "변경"이 됐다.
 *  앞뒤로 같은 블록은 "같음"으로 두고 가운데만 비교하고, 가운데도 크면 양쪽에 한 번씩만 나오는 같은 블록을 기준점으로 잘라 조각마다 비교한다
 *  (조각 하나가 여전히 아주 크면 그 조각은 kordoc 대로 차례대로 짝지어진다) */
export function diffBlockLists(A: IRBlock[], B: IRBlock[]): DiffResult {
  const ka = A.map(blockKey);
  const kb = B.map(blockKey);
  let p = 0;
  while (p < A.length && p < B.length && ka[p] === kb[p]) p++;
  let s = 0;
  while (s < A.length - p && s < B.length - p && ka[A.length - 1 - s] === kb[B.length - 1 - s]) s++;
  const out: DiffResult = { stats: { added: 0, removed: 0, modified: 0, unchanged: 0 }, diffs: [] };
  const same = (i: number, j: number) => { out.diffs.push({ type: 'unchanged', before: A[i], after: B[j], similarity: 1 }); out.stats.unchanged++; };
  const part = (i0: number, i1: number, j0: number, j1: number) => {
    if (i0 === i1 && j0 === j1) return;
    // 기준점 없이 큰 조각(조 번호가 모두 밀린 규정: 1,000조 31초·2,000조 136초)은 kordoc 짝짓기가 블록 수 곱만큼 느리다 → 차례대로 짝짓는다
    if ((i1 - i0) * (j1 - j0) > SEQUENTIAL_FROM) {
      for (let k = 0; i0 + k < i1 || j0 + k < j1; k++) {
        const a = i0 + k < i1 ? A[i0 + k] : undefined;
        const b = j0 + k < j1 ? B[j0 + k] : undefined;
        if (a && b) {
          const eq = sameText(a) === sameText(b);
          out.diffs.push({ type: eq ? 'unchanged' : 'modified', before: a, after: b, similarity: eq ? 1 : 0.5 });
          if (eq) out.stats.unchanged++; else out.stats.modified++;
        } else if (a) { out.diffs.push({ type: 'removed', before: a }); out.stats.removed++; }
        else { out.diffs.push({ type: 'added', after: b }); out.stats.added++; }
      }
      return;
    }
    const d = diffBlocks(A.slice(i0, i1), B.slice(j0, j1));
    for (const x of d.diffs) out.diffs.push(x);
    out.stats.added += d.stats.added;
    out.stats.removed += d.stats.removed;
    out.stats.modified += d.stats.modified;
    out.stats.unchanged += d.stats.unchanged;
  };
  for (let k = 0; k < p; k++) same(k, k);
  const i1 = A.length - s;
  const j1 = B.length - s;
  if ((i1 - p) * (j1 - p) <= ANCHOR_FROM) part(p, i1, p, j1);
  else {
    let i = p;
    let j = p;
    for (const [ai, bj] of anchors(ka, kb, p, i1, p, j1)) { part(i, ai, j, bj); same(ai, bj); i = ai + 1; j = bj + 1; }
    part(i, i1, j, j1);
  }
  for (let k = s; k > 0; k--) same(A.length - k, B.length - k);
  return foldEqualPairs(out);
}

/** 기준점 없이 이만큼 넘는 조각은 차례대로 짝짓는다 (500 × 500) */
const SEQUENTIAL_FROM = 250_000;

/** 빈칸·표지만 다른 "뺌 + 새로 넣음" 짝을 같음으로 접는다. 목록·문단·제목·한 칸 표처럼 갈래가 달라 엔진이 짝짓지 않은 같은 글이
 *  HWPX·PDF 비교에서 쌍마다 수십 개 나왔다. 사이에 같은 블록이 없는 변경 묶음 안에서만 짝짓는다(사이에 같은 블록이 끼면 옮긴 것이라 그대로) */
function foldEqualPairs(out: DiffResult): DiffResult {
  const key = (b?: IRBlock) => b?.type === 'table' ? sameText(b) : blockText(b).replace(/[\s·]+/g, '');
  const ds = out.diffs;
  const drop = new Set<number>();
  for (let start = 0; start < ds.length; ) {
    let end = start;
    while (end < ds.length && ds[end].type !== 'unchanged') end++;
    // 묶음 안의 넣음을 글 열쇠별로 (먼저 나온 것부터 짝)
    const added = new Map<string, number[]>();
    for (let k = start; k < end; k++) {
      if (ds[k].type !== 'added') continue;
      const kk = key(ds[k].after);
      if (kk) added.set(kk, [...(added.get(kk) ?? []), k]);
    }
    for (let k = start; k < end; k++) {
      const d = ds[k];
      if (d.type !== 'removed') continue;
      const kk = key(d.before);
      const j = kk ? added.get(kk)?.shift() : undefined;
      if (j === undefined) continue;
      ds[k] = { type: 'unchanged', before: d.before, after: ds[j].after, similarity: 1 };
      drop.add(j);
      out.stats.added--;
      out.stats.removed--;
      out.stats.unchanged++;
    }
    start = end + 1;
  }
  out.diffs = ds.filter((_, i) => !drop.has(i));
  return out;
}

/** 표 캡션(표 제목·단위 줄)을 표 앞(아래 캡션은 뒤)의 문단으로 푼다. 캡션은 칸 글에도 표 열쇠에도 없어 "(단위: 천원)" 을 "(단위: 백만원)" 으로
 *  고친 문서가 "두 문서 내용이 같습니다" 였다. 표 열쇠에 넣지 않고 문단으로 푸는 까닭: 같은 글이 한글에서는 캡션, PDF 에서는 표 앞 문단으로
 *  읽혀 거짓 차이가 났다(캡션 든 실문서 한글 ↔ PDF 18쌍 가운데 17쌍에서 줄었다). 여러 문단 캡션도 한 문단으로 둔다:
 *  HWP 는 빈칸으로, HWPX 는 줄바꿈으로 이어 와서 줄마다 나누면 같은 문서가 달라진다. 칸 안 표의 캡션은 칸 글에 이미 들어 있다 */
export function liftCaptions(blocks: IRBlock[]): IRBlock[] {
  return blocks.flatMap((b) => {
    if (b.type !== 'table' || !b.table?.caption?.trim()) return [b];
    const { caption, captionBlocks: _, captionBelow, ...table } = b.table;
    const cap: IRBlock = { type: 'paragraph', text: caption, pageNumber: b.pageNumber };
    return captionBelow ? [{ ...b, table }, cap] : [cap, { ...b, table }];
  });
}

/** 작업자 스레드에서 두 문서를 읽고 비교한다 (1,000문단 비교에 엔진이 18초쯤 멈추고 취소도 못 받았다). 받는 값은 구조화 복제되는 Uint8Array */
registerJob('compare', (data: { a: Uint8Array; b: Uint8Array }) => compareBytes(data));

/** 이보다 작은 문서 둘은 작업자 없이 이 스레드에서 비교한다. 작업자를 띄우는 데만 0.3초라 6KB 문서 비교가 늘 300ms 걸렸다(글 보기 15ms, 64차).
 *  HWP·PDF 는 바이트가 작아도 풀린 내용·쪽이 많을 수 있어 늘 작업자로, HWPX 등 ZIP 은 풀린 XML 크기도 본다(쪽 미리보기 kordocPages 와 같은 기준) */
const INLINE_BYTES = 256 * 1024;
const INLINE_XML_BYTES = 2 * 1024 * 1024;
const light = (u: Uint8Array): boolean => {
  if (u.length >= INLINE_BYTES) return false;
  if (u[0] === 0xd0 && u[1] === 0xcf && u[2] === 0x11 && u[3] === 0xe0) return false;
  if (u[0] === 0x25 && u[1] === 0x50 && u[2] === 0x44 && u[3] === 0x46) return false;
  return zipXmlBytes(u) < INLINE_XML_BYTES;
};

async function compareBytes({ a, b }: { a: Uint8Array; b: Uint8Array }): Promise<DiffResult> {
  const buf = (u: Uint8Array) => Buffer.from(u.buffer, u.byteOffset, u.byteLength);
  const [ra, rb] = await Promise.all([parse(buf(a), { reflowPages: false }), parse(buf(b), { reflowPages: false })]);
  // kordoc compare 와 같은 문구 (compareError 가 어느 쪽인지 읽는다)
  if (!ra.success) throw new Error(`문서A 파싱 실패: ${ra.error}`);
  if (!rb.success) throw new Error(`문서B 파싱 실패: ${rb.error}`);
  for (const [side, result] of [['옛 문서', ra], ['새 문서', rb]] as const) {
    const unread = result.warnings?.find((w) => w.code === 'NEEDS_OCR' || w.code === 'OCR_FAILED');
    if (unread) {
      const page = unread.page ? ' ' + unread.page + '쪽' : '';
      throw new Error(side + page + '에서 글자를 읽지 못해 비교를 중단했습니다. 글자 읽기(OCR)를 마친 문서로 다시 비교하세요.');
    }
    const partial = result.warnings?.find((w) => ['PARTIAL_PARSE', 'TRUNCATED_TABLE', 'UNSUPPORTED_ELEMENT'].includes(w.code));
    if (partial) throw new Error(side + '의 일부를 읽지 못해 비교를 중단했습니다. ' + partial.message);
  }
  return diffBlockLists(liftCaptions(ra.blocks), liftCaptions(rb.blocks));
}

/** 여러 줄 글(표는 행마다 한 줄)은 줄부터 맞추고, 짝지은 줄 안에서 어절을 견준다. 사이에 남은 줄은 차례대로 짝짓고 남는 줄은 통째로 바뀜 */
function lineDiff(a: string, b: string): { old: Seg[]; new: Seg[] } {
  const A = a.split('\n');
  const B = b.split('\n');
  const w = B.length + 1;
  // 줄이 아주 많으면 맞추지 않고 차례대로 짝짓는다
  const dp = A.length * B.length > 4_000_000 ? null : new Uint32Array((A.length + 1) * w);
  if (dp) {
    for (let i = A.length - 1; i >= 0; i--) {
      for (let j = B.length - 1; j >= 0; j--) dp[i * w + j] = A[i] === B[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const oldL: Seg[][] = [];
  const newL: Seg[][] = [];
  const gap = (i0: number, i1: number, j0: number, j1: number) => {
    for (let k = 0; i0 + k < i1 || j0 + k < j1; k++) {
      if (i0 + k < i1 && j0 + k < j1) {
        const d = wordDiff(A[i0 + k], B[j0 + k]);
        oldL.push(d.old);
        newL.push(d.new);
      } else if (i0 + k < i1) oldL.push([{ text: A[i0 + k], changed: true }]);
      else newL.push([{ text: B[j0 + k], changed: true }]);
    }
  };
  let i = 0;
  let j = 0;
  if (dp) {
    let gi = 0;
    let gj = 0;
    while (i < A.length && j < B.length) {
      if (A[i] === B[j]) {
        gap(gi, i, gj, j);
        oldL.push([{ text: A[i], changed: false }]);
        newL.push([{ text: B[j], changed: false }]);
        gi = ++i;
        gj = ++j;
      } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
      else j++;
    }
    gap(gi, A.length, gj, B.length);
  } else gap(0, A.length, 0, B.length);
  const flat = (lines: Seg[][]) => {
    const out: Seg[] = [];
    lines.forEach((segs, k) => {
      for (const s of k ? [{ text: '\n', changed: false }, ...segs] : segs) {
        const last = out.at(-1);
        if (!s.text) continue;
        if (last && last.changed === s.changed) last.text += s.text;
        else out.push({ ...s });
      }
    });
    return out;
  };
  return { old: flat(oldL), new: flat(newL) };
}

/** 어절 단위 차이 — 같은 어절은 그대로, 다른 어절만 changed.
 *  여러 줄 글은 줄마다 견준다: 통째로 견주면 큰 표(어절 2,000개 넘게)는 아래 한도에 걸려 몇 칸만 바뀌어도 표 전체가 바뀐 것으로 나왔고,
 *  줄 끝과 다음 줄 첫머리가 함께 바뀌면 굵게가 줄바꿈을 넘어 대비표에 별표가 글자로 찍혔다 */
/** 낱말 비교에서 빈칸 덩어리는 길이·종류(빈칸·탭)가 달라도 같다 */
const sameWord = (x: string, y: string) => x === y || (/^\s+$/.test(x) && /^\s+$/.test(y));

export function wordDiff(a: string, b: string): { old: Seg[]; new: Seg[] } {
  if (a.includes('\n') || b.includes('\n')) return lineDiff(a, b);
  // 같은 행의 다른 칸으로 옮긴 낱말은 양쪽에서 모두 표시한다. 행 전체를 견주면 구분선만 표시됐다.
  const divider = a.includes(' \u0001 ') ? ' \u0001 ' : ' │ ';
  if (a.includes(divider) && b.includes(divider)) {
    const left = a.split(divider), right = b.split(divider);
    if (left.length === right.length) {
      const old: Seg[] = [], neu: Seg[] = [];
      for (let k = 0; k < left.length; k++) {
        if (k) { old.push({ text: divider, changed: false }); neu.push({ text: divider, changed: false }); }
        const cell = wordDiff(left[k], right[k]);
        for (const s of cell.old) old.push(s);
        for (const s of cell.new) neu.push(s);
      }
      return { old, new: neu };
    }
  }
  const A = a.match(/\s+|\S+/g) ?? [];
  const B = b.match(/\s+|\S+/g) ?? [];
  if (A.length * B.length > 4_000_000) return { old: [{ text: a, changed: true }], new: [{ text: b, changed: true }] };
  const w = B.length + 1;
  const dp = new Uint32Array((A.length + 1) * w);
  for (let i = A.length - 1; i >= 0; i--) {
    for (let j = B.length - 1; j >= 0; j--) {
      dp[i * w + j] = sameWord(A[i], B[j]) ?dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const old: Seg[] = [];
  const neu: Seg[] = [];
  const push = (to: Seg[], text: string, changed: boolean) => {
    const last = to.at(-1);
    if (last && last.changed === changed) last.text += text;
    else to.push({ text, changed });
  };
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    if (sameWord(A[i], B[j])) { push(old, A[i++], false); push(neu, B[j++], false); }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) push(old, A[i++], true);
    else push(neu, B[j++], true);
  }
  while (i < A.length) push(old, A[i++], true);
  while (j < B.length) push(neu, B[j++], true);
  return { old: joinGaps(old), new: joinGaps(neu) };
}

/** 바뀐 어절 사이의 띄어쓰기는 바뀐 덩어리에 붙인다 ("**주소를** **둔**" → "**주소를 둔**") */
function joinGaps(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (let k = 0; k < segs.length; k++) {
    const s = segs[k];
    const prev = out.at(-1);
    if (!s.changed && /^\s+$/.test(s.text) && prev?.changed && segs[k + 1]?.changed) {
      prev.text += s.text + segs[k + 1].text;
      k++;
    } else if (prev && prev.changed === s.changed) prev.text += s.text;
    else out.push({ ...s });
  }
  return out;
}

/** 바뀐 조각을 감싸되 앞뒤 공백은 밖으로 (마크다운 굵게가 공백으로 시작·끝나면 안 됨). 줄바꿈을 넘는 조각은 줄마다 감싼다 —
 *  표 칸 글은 <br> 로 갈려 문단이 되므로 "**새1<br>새2**" 의 별표가 짝을 잃고 글자로 찍혔다(이웃 두 줄의 끝·첫 어절이 함께 바뀐 경우) */
export function markSegs(segs: Seg[], esc: (s: string) => string, open: string, close: string): string {
  const wrap = (part: string) => {
    if (!part.trim()) return esc(part);
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(part)!;
    return `${m[1]}${open}${esc(m[2])}${close}${m[3]}`;
  };
  return segs.map((s) => {
    if (!s.changed || !s.text.trim()) return esc(s.text);
    return s.text.split(/(\r?\n)/).map((part) => (/^\r?\n$/.test(part) ? esc(part) : wrap(part))).join('');
  }).join('');
}

/** 여러 줄 글(표·여러 문단)을 줄마다 굵게. 통째로 감싸면 줄바꿈(<br>)을 넘는 굵게가 풀려 별표가 글자로 찍힌다 */
const boldLines = (text: string) => text.split(/\r?\n/).map((l) => markSegs([{ text: l, changed: true }], (s) => s.replace(/[\\`*_|<>$[\]#~]/g, (ch) => `\\${ch}`), '**', '**')).join('<br>');

const TYPE_LABEL: Record<Row['type'], string> = { added: '신설', removed: '삭제', modified: '변경', unchanged: '같음' };
const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** GFM 표 칸 안 — 마크다운 기호·수식 표지($)·꺾쇠는 글자로, 줄바꿈은 <br> */
const escCell = (s: string) => s.replace(/[\\`*_|<>$[\]#~]/g, (ch) => `\\${ch}`).replace(/\r?\n/g, '<br>');

function cells(r: Row, esc: (s: string) => string, open: string, close: string): [string, string] {
  if (r.type !== 'modified') return [esc(r.old), esc(r.new)];
  const d = wordDiff(r.old, r.new);
  return [markSegs(d.old, esc, open, close), markSegs(d.new, esc, open, close)];
}

function htmlReport(title: string, sub: string, rows: Row[]): string {
  const body = rows.map((r) => {
    const [o, n] = cells(r, escHtml, '<u>', '</u>');
    return `<tr class="${r.type}"><td class="k">${TYPE_LABEL[r.type]}</td><td>${o}</td><td>${n}</td></tr>`;
  }).join('\n');
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>${escHtml(title)}</title><style>
body{font-family:"맑은 고딕","Malgun Gothic","Apple SD Gothic Neo",sans-serif;margin:24px;color:#222}
h1{font-size:20px;text-align:center;margin-bottom:4px}p.sub{text-align:center;color:#666;margin-top:0}
table{border-collapse:collapse;width:100%;table-layout:fixed}
th,td{border:1px solid #999;padding:6px 8px;vertical-align:top;white-space:pre-wrap;word-break:keep-all;font-size:14px;line-height:1.6}
th{background:#eef2f8}td.k,th.k{width:56px;text-align:center;color:#555}
u{font-weight:bold;text-decoration-color:#c00}tr.added td{background:#f3fbf3}tr.removed td{background:#fdf3f3}tr.unchanged td{color:#777}
@media print{body{margin:0}}
</style></head><body>
<h1>${escHtml(title)}</h1><p class="sub">${escHtml(sub)}</p>
<table><tr><th class="k">구분</th><th>현 행</th><th>개 정 안</th></tr>
${body}
</table></body></html>
`;
}

function mdReport(title: string, sub: string, rows: Row[]): string {
  const lines = rows.map((r) => {
    const [o, n] = cells(r, escCell, '**', '**');
    return `| ${TYPE_LABEL[r.type]} | ${o || ' '} | ${n || ' '} |`;
  });
  return `# ${title}\n\n${sub}\n\n| 구분 | 현 행 | 개 정 안 |\n| --- | --- | --- |\n${lines.join('\n')}\n`;
}

/** kordoc compare 의 "문서A 파싱 실패: …" → 어느 쪽 문서를 못 읽었는지와 할 일 (A 가 옛 문서, B 가 새 문서) */
export function compareError(err: unknown): unknown {
  const m = /^문서([AB]) 파싱 실패:\s*([\s\S]*)$/.exec(err instanceof Error ? err.message : String(err));
  if (!m) return err;
  const which = m[1] === 'A' ? '옛 문서' : '새 문서';
  const why = m[2].trim() ? parseFailure({ error: m[2] }).message : '파일이 손상됐거나 비교할 수 없는 형식입니다.';
  return new Error(`${which}를 읽지 못했습니다. ${why}`);
}

/** 엔진 비교 결과를 사람이 보는 기준으로 마무리한다: 글이 한 글자라도 다르면 "변경", 갈래만 다른 같은 글은 "같음",
 *  글 없는 차이는 빼고 숫자를 다시 센다 */
export function settleDiff(diff: DiffResult): DiffResult {
  for (const d of diff.diffs) if (d.type === 'unchanged' && sameText(d.before) !== sameText(d.after)) d.type = 'modified';
  // 갈래만 다른(제목 ↔ 문단) 같은 글이 바로 붙은 "뺌·새로 넣음"으로 나왔으면 "같음"으로 (엔진은 갈래가 다르면 짝짓지 않는다)
  const kind = (b?: IRBlock) => (b?.type === 'heading' ? 'paragraph' : b?.type);
  for (let k = 0; k + 1 < diff.diffs.length; k++) {
    const x = diff.diffs[k], y = diff.diffs[k + 1];
    const [del, add] = x.type === 'removed' && y.type === 'added' ? [x, y] : x.type === 'added' && y.type === 'removed' ? [y, x] : [null, null];
    if (!del || !add || kind(del.before) !== kind(add.after) || sameText(del.before) !== sameText(add.after)) continue;
    diff.diffs.splice(k, 2, { type: 'unchanged', before: del.before, after: add.after, similarity: 1 });
  }
  // 글이 없는 차이(구분선만 넣음)는 목록에 안 나오니 숫자에서도 뺀다 (머리 숫자는 1인데 목록이 비었다)
  diff.diffs = diff.diffs.filter((d) => blockText(d.before) || blockText(d.after) || imageSig(d.before) || imageSig(d.after));
  diff.stats = { added: 0, removed: 0, modified: 0, unchanged: 0 };
  for (const d of diff.diffs) diff.stats[d.type]++;
  return diff;
}

export async function diffFiles(oldPath: string, newPath: string, signal?: AbortSignal) {
  sendProgress({ current: 0, total: 2, message: '두 문서 읽는 중' });
  const [a, b] = await Promise.all([readFile(oldPath), readFile(newPath)]);
  signal?.throwIfAborted();
  // 작업자에서 비교한다: 엔진은 그동안 다른 요청을 받고, 취소하면 작업자를 끝내 바로 멈춘다 (시작 파일을 모르는 시험에서는 같은 스레드).
  // 작은 문서 둘은 작업자 없이(light)
  const run = light(a) && light(b) ? compareBytes({ a, b }) : runJob<DiffResult>('compare', { a, b }, { signal }).result;
  const diff = await run.catch((err) => { throw compareError(err); });
  signal?.throwIfAborted();
  // 엔진은 99% 넘게 닮은 문단·표를 "같음"으로 낸다. 긴 조문에서 금액 한 글자("1,000만원" → "9,000만원")나
  // "할 수 있으며" → "할 수 없으며" 만 바뀐 것이 "바뀐 곳 없음"으로 나가면 안 된다 → 글이 한 글자라도 다르면 "변경"
  // 띄어쓰기·탭만 다른 것은 같다 (HWP 는 고르게 벌린 "일    시"·탭을 그대로, HWPX 는 빈칸 하나로 읽어 같은 문서가 16곳 "변경"으로 나왔다)
  settleDiff(diff);
  sendProgress({ current: 1, total: 2, message: '비교 결과 정리 중' });
  return diff;
}

const statLine = (s: CompareResult['stats']) => `변경 ${s.modified} · 신설 ${s.added} · 삭제 ${s.removed} · 같음 ${s.unchanged}`;

/** 엑셀 한 칸에 넣을 수 있는 글자 수 */
const XLSX_CELL_MAX = 32767;
const XLSX_CUT_NOTE = '\n(엑셀 한 칸에 넣을 수 있는 32,767자를 넘어 뒤를 잘랐습니다. 전체 글은 한글·HTML로 저장한 대조표나 나란히 보기에서 보세요)';
/** 대조표 칸 글을 엑셀 한 칸 한도 안으로 자르고 잘랐다고 적는다: 1,000줄 표 하나가 바뀌면 칸 글이 36,696자로 한도를 넘었다 */
function xlsxCell(s: string): string {
  if (s.length <= XLSX_CELL_MAX) return s;
  let cut = XLSX_CELL_MAX - XLSX_CUT_NOTE.length;
  // 두 칸짜리 글자(그림 문자 등)를 반으로 자르지 않는다
  if (/[\uD800-\uDBFF]/.test(s[cut - 1])) cut--;
  return `${s.slice(0, cut)}${XLSX_CUT_NOTE}`;
}

export async function compareDocs(
  p: { old_path: string; new_path: string; export?: 'html' | 'md' | 'xlsx'; output_path?: string },
  signal?: AbortSignal,
): Promise<CompareResult> {
  const diff = await diffFiles(p.old_path, p.new_path, signal);
  const rows = compareRows(diff.diffs);
  if (!p.export) return { stats: diff.stats, rows };

  const title = '신구대조표';
  const sub = `현행: ${basename(p.old_path)} · 개정안: ${basename(p.new_path)} (${statLine(diff.stats)})`;
  let data: Buffer | string;
  if (p.export === 'html') data = htmlReport(title, sub, rows);
  else if (p.export === 'md') data = mdReport(title, sub, rows);
  else {
    data = await buildXlsx([{
      name: title,
      header: true,
      rows: [['구분', '현 행', '개 정 안'], ...rows.map((r) => [TYPE_LABEL[r.type], xlsxCell(r.old), xlsxCell(r.new)])],
    }]);
  }
  signal?.throwIfAborted();
  // 이름은 빈 파일로 먼저 잡는다: 고르기만 하면 같은 이름을 고른 다른 작업(다른 창·MCP 엔진)과 겹칠 때 뒤 작업이 앞 결과를 덮었다
  const outPath = outputFile({ output_path: p.output_path, source: p.new_path, name: `${stemOf(p.new_path)}_신구대조표.${p.export}`, claim: true });
  // 결과 파일은 옆에 다 쓴 뒤 바꿔 넣는다(쓰다 꺼지면 반쪽 대조표가 남았다)
  await writeClaimed(outPath, data);
  return { stats: diff.stats, rows, output_path: outPath };
}

/** 공식 여백(좌우 20mm) A4 본문 폭 170mm 를 두 칸으로 나눈 HWPUNIT */
const HALF_WIDTH = String(Math.floor((170 * 7200) / 25.4 / 2));

/** 신·구조문대비표 — 법제 관행: 안 바뀐 곳 "(현행과 같음)", 새 조문 "<신 설>", 지운 조문 "<삭 제>", 바뀐 어절 굵게 */
export async function compareHwpx(
  p: { old_path: string; new_path: string; title?: string; output_path?: string },
  signal?: AbortSignal,
): Promise<{ output_path: string; stats: CompareResult['stats'] }> {
  const diff = await diffFiles(p.old_path, p.new_path, signal);
  const rows = compareRows(diff.diffs);
  if (!rows.some((r) => r.type !== 'unchanged')) throw new Error('두 문서 내용이 같습니다. 바뀐 곳이 없어 대조표를 만들지 않았습니다. 고친 문서를 새 문서 자리에 넣었는지 확인하세요.');
  const lines = rows.map((r) => {
    if (r.type === 'unchanged') return `| ${escCell(r.old)} | (현행과 같음) |`;
    if (r.type === 'added') return `| ${escCell('<신 설>')} | ${boldLines(r.new)} |`;
    if (r.type === 'removed') return `| ${boldLines(r.old)} | ${escCell('<삭 제>')} |`;
    const [o, n] = cells(r, escCell, '**', '**');
    return `| ${o} | ${n} |`;
  });
  const title = p.title?.trim() || '신·구조문대비표';
  const md = `# ${escCell(title)}\n\n| 현 행 | 개 정 안 |\n| --- | --- |\n${lines.join('\n')}\n`;
  const profile = { tables: [{ table_index: 0, rows: rows.length + 1, cols: 2, col_widths_hwpunit: [HALF_WIDTH, HALF_WIDTH], cells: [], used_border_fills: {} }] };
  const buf = await markdownToHwpx(md, { gongmun: { preset: 'official', endMark: false }, profile });
  // 멈췄으면 쓰지 않는다 (화면은 저장을 지웠는데 엔진이 파일을 썼다)
  signal?.throwIfAborted();
  const outPath = outputFile({ output_path: p.output_path, source: p.new_path, name: `${stemOf(p.new_path)}_신구조문대비표.hwpx`, claim: true });
  await writeClaimed(outPath, Buffer.from(buf));
  return { output_path: outPath, stats: diff.stats };
}

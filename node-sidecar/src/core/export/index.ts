/** PDF 만들기 — export_pdf(한 문서) · bundle_pdf(본문+붙임 합본) · pdf_stamp(워터마크·쪽번호)
 *
 * 문서 → PDF: HWP·HWPX 는 kordoc 쪽 SVG(미리보기·쪽 다듬기와 같은 조판)를 Chromium 으로 인쇄(실패하면 rhwp 쪽 SVG), PDF 는 그대로, 이미지는 A4 쪽으로,
 * 그 밖(워드·엑셀·파워포인트·md 등)은 글 변환 후 인쇄용 PDF(Chromium). Chromium 은 Edge·Chrome 을 찾아 쓴다.
 * 보안(암호) 설정 때문에 pdf-lib 이 못 여는 PDF 는 PDFium 으로 쪽을 그림으로 바꿔 합친다.
 */

import { hasBookmarks, isSigned, lossNote, pinHiddenLayers, saveCopied, unreadablePages, type PdfLoss } from './pdf-safe.js';
import { readFile, stat } from 'node:fs/promises';
import { atomicWriteFile } from '../files/io.js';
import { overwriteBacked, rememberMade } from '../files/backup.js';
import { basename, join } from 'node:path';
import { blocksToMarkdown, extractClickHereFields, renderHtml } from 'kordoc';
import { PDFDocument } from 'pdf-lib';
import type { BatchItemResult } from '../../types/rpc-contract.js';
import { progressScope, sendProgress } from '../../infra/progress.js';
import { logger } from '../../infra/logger.js';
import { errorText } from '../errors.js';
import { parseDoc } from '../converter/index.js';
import { plainTextMarkdown } from '../converter/text-blocks.js';
import { formatOf, TEXT_FORMATS, tiffPages } from '../files/format.js';
import { outputFile, sameFile, stemOf } from '../output/index.js';
import { pdfPageCount, renderPdfPage, withPdfFile } from '../pdf-pages/work.js';
import { fillRaw } from '../fill/worker.js';
import { rhwpPages, tooBigForRhwp } from '../render/rhwp.js';
import { kordocPages } from '../render/kordoc-preview.js';
import { BrowserError, htmlToPdf, pagesToPdf, withAssetDir, withBrowserSession } from './chromium.js';
import { pageBox, stampPdf } from './stamp.js';
import { markLinkTargets, relink } from '../pdf-pages/links.js';
import { checkPageTree, MAX_READ_BYTES, MAX_WORK_BYTES, pdfTooBig, tooManyPagesOutside } from '../pdf-pages/tree.js';

const A4: [number, number] = [595.28, 841.89];

async function imageToPdf(path: string): Promise<Uint8Array> {
  const sharp = (await import('sharp')).default;
  const buf = await readFile(path);
  const doc = await PDFDocument.create();
  // 스캐너·팩스의 여러 장짜리 TIFF 는 장마다 한 쪽 (GIF 는 첫 장만: 움직이는 그림의 장은 쪽이 아니다)
  const pages = await tiffPages(buf);
  for (let i = 0; i < pages; i++) {
    const img = sharp(buf, { page: i }).rotate();
    const meta = await img.metadata();
    const jpeg = meta.format === 'jpeg';
    // PNG 는 pdf-lib 이 엔진 스레드에서 다 풀어 다시 압축한다(8000px 정사각 1.1초·RSS +715MB) → 긴 변 4000px(A4 에 약 340dpi)까지만
    const data = jpeg ? await img.jpeg({ quality: 90 }).toBuffer() : await img.resize({ width: 4000, height: 4000, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    const pic = jpeg ? await doc.embedJpg(data) : await doc.embedPng(data);
    const [pw, ph] = pic.width > pic.height ? [A4[1], A4[0]] : A4;
    const s = Math.min(pw / pic.width, ph / pic.height);
    const page = doc.addPage([pw, ph]);
    page.drawImage(pic, { x: (pw - pic.width * s) / 2, y: (ph - pic.height * s) / 2, width: pic.width * s, height: pic.height * s });
  }
  return doc.save();
}

/** 그림 형식 → 파일 확장자 (파일 주소로 여는 그림은 브라우저가 확장자로 형식을 안다: SVG 는 .svg 여야 그린다) */
function imageExt(mime: string): string {
  const sub = /^image\/([a-z0-9.+-]+)/i.exec(mime)?.[1].toLowerCase() ?? 'bin';
  return sub.startsWith('svg') ? '.svg' : sub === 'jpeg' ? '.jpg' : `.${sub.replace(/[^a-z0-9]/g, '')}`;
}

/** 본문이 가리키는 그림 이름을 파일 이름으로: 마크다운 표기와 병합 표(HTML) 칸의 <img>. 파일 이름은 image_N 꼴이라야 엔진이 칸의 <img> 를 태그로 둔다 */
export function linkImages(md: string, byName: ReadonlyMap<string, string>): string {
  return md.replace(/(!\[[^\]]*\]\(|<img src=")([^)"\s]+)(?=[)"])/g, (m, a: string, src: string) => (byName.has(src) ? a + byName.get(src) : m));
}

/** 글 변환본 PDF: 그림은 임시 폴더 파일로 두고 본문은 그 파일 이름으로 건다 (data URI 로 넣으면 사진 20MB 에 1.9GB) */
async function textToPdf(path: string, signal?: AbortSignal): Promise<Uint8Array> {
  const fmt = formatOf(path);
  // CSV 는 표로 (쉼표로 이은 한 문단이 됐다), 글자 파일은 줄 모양 그대로
  if (fmt === 'csv' || fmt === 'txt') {
    const r = await parseDoc(path, { signal });
    return htmlToPdf(renderHtml(fmt === 'csv' && r.blocks.length ? blocksToMarkdown(r.blocks) : plainTextMarkdown(r.markdown), { preset: 'default', title: stemOf(path) }), signal);
  }
  // 브라우저 인쇄라 BMP·TIFF 그림은 그려지지 않는다: 그런 그림만 PNG 로. PDF 그림은 읽는 차례 제자리에
  const r = await parseDoc(path, { images: true, drawableImages: true, imagePlacement: 'flow', signal });
  const images = r.images ?? [];
  // PDF 제목은 문서 이름으로: 제목 태그가 없으면 브라우저가 연 주소(임시 폴더의 page.html)를 제목으로 적는다
  // 글 안의 $…$ 는 문서에서 읽은 수식이다 (원문 글자 $ 는 \$ 로 온다). MD 원고의 $ 는 가격일 수 있어 그대로
  // 문단 안 줄바꿈은 원본이 나눈 줄이라 지킨다. MD 원고만 마크다운대로 빈칸 (웹 페이지 변환과 같게)
  const html = (md: string) => renderHtml(md, { preset: 'default', breaks: fmt !== 'md', inlineMath: fmt !== 'md', title: stemOf(path) });
  if (!images.length) return htmlToPdf(html(r.markdown), signal);
  return withAssetDir(async (dir) => {
    // 파일 이름은 차례 번호로 (문서 속 그림 이름은 쓰지 않는다: 경로 글자·겹침)
    const byName = new Map<string, string>();
    for (const [i, img] of images.entries()) {
      signal?.throwIfAborted();
      const name = `image_${i + 1}${imageExt(img.mimeType)}`;
      await atomicWriteFile(join(dir, name), img.data);
      byName.set(img.filename, name);
    }
    return htmlToPdf(html(linkImages(r.markdown, byName)), signal, dir);
  });
}

/** 대체 렌더로 만든 PDF 에 붙이는 알림 — 표·쪽 나눔이 원본과 다를 수 있다 */
export const FALLBACK_NOTE = '쪽을 원본대로 그리지 못해 다른 방식으로 PDF를 만들었습니다. 표·쪽 나눔이 원본과 다를 수 있습니다. 열어서 확인하세요.';
/** 워드·엑셀·파워포인트·옛 한글 형식은 쪽 모양 그대로가 아니라 글·표·그림을 뽑아 A4 로 다시 짠다 (화면은 "인쇄 모양 그대로"라고 적혀 있다) */
export const OFFICE_NOTE = '이 형식(워드·엑셀·파워포인트·옛 한글 HWP 3.0·HML 등)은 쪽 모양 그대로가 아니라 글·표·그림만 옮겨 A4 쪽으로 다시 짠 PDF입니다. 쪽 나눔·배치가 원본과 다를 수 있습니다.';
/** 보안 설정 PDF 를 쪽 그림으로 넣었다는 알림 */
export const securedNote = (names: string[]) => `보안 설정이 걸렸거나 꺼 둔 레이어가 있거나 쪽을 그대로 옮길 수 없는 PDF는 쪽을 그림으로 넣어 글자 찾기·복사가 되지 않습니다: ${[...new Set(names)].join(', ')}`;

/** 비워 둔 누름틀의 안내 글자("붙임을 입력하세요")를 공백으로 채운 사본. 한/글은 인쇄에 안내 글자를 찍지 않는데 rhwp 는 찍어서
 *  명부로 만든 공문 100장이 빨간 안내 글자째 인쇄됐다. 못 읽으면 받은 그대로 */
export async function blankGuides(bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
  try {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const all = await extractClickHereFields(ab);
    const names = new Set(all.filter((f) => !f.value.trim() && f.placeholder?.trim()).map((f) => f.name));
    if (!names.size) return bytes;
    // 같은 이름 누름틀이 여럿이면 차례대로 값을 준다: 이름 하나에 글 하나를 주면 채워 둔 같은 이름 칸까지 빈칸으로 바뀌었다
    const values = Object.fromEntries([...names].map((n) => [n, all.filter((f) => f.name === n).map((f) => (f.value.trim() ? f.value : ' '))]));
    // 큰 표가 든 문서는 작업자에서 채운다(fillRaw)
    return new Uint8Array((await fillRaw(ab, values, undefined, signal)).buffer);
  } catch (err) {
    logger.warn(`[pdf] 빈 누름틀 비우기 실패, 그대로 그림: ${err instanceof Error ? err.message : err}`);
    return bytes;
  }
}

/** @param note 원본대로 그리지 못해 대체 렌더로 만들었을 때 부른다 (성공에 묻히지 않게 화면에 올릴 알림) */
export async function docToPdf(path: string, signal?: AbortSignal, note?: (warning: string) => void, maxBytes = MAX_READ_BYTES): Promise<Uint8Array> {
  const fmt = formatOf(path);
  if (fmt === 'pdf') {
    // 통째로 읽기 전에 크기를 본다 (쪽 번호 넣기는 PDF 작업 화면과 같은 상한, 용량 줄이기는 읽을 수 있는 데까지)
    const size = (await stat(path)).size;
    if (size > maxBytes) throw new Error(pdfTooBig(size, maxBytes));
    return new Uint8Array(await readFile(path));
  }
  if (fmt === 'hwp' || fmt === 'hwpx') {
    const raw = new Uint8Array(await readFile(path));
    // 쪽마다 취소를 본다: 안 보면 수백 쪽 문서는 취소한 뒤에도 끝까지 만들어 파일까지 쓴다
    const onPage = (n: number) => { signal?.throwIfAborted(); if (n % 20 === 0) sendProgress({ current: n, total: 0, message: `PDF 만드는 중 (${n}쪽)` }); };
    // kordoc 쪽 SVG → Chromium 인쇄, 쪽 묶음마다 찍어 잇는다. kordoc 은 빈 누름틀 안내 글자를 그리지 않는다(한/글 인쇄와 같다)
    try {
      return await pagesToPdf(kordocPages(raw, undefined, signal), onPage, signal);
    } catch (err) {
      // 브라우저 탓(없음·띄우지 못함·찍다 멈춤)은 rhwp 로 다시 그려도 같은 브라우저로 찍는다: 넘기면 한 번 더 기다린 뒤 같은 오류였다
      if (signal?.aborted || err instanceof BrowserError) throw err;
      logger.warn(`[pdf] kordoc 조판 실패 → rhwp: ${err instanceof Error ? err.message : err}`);
    }
    signal?.throwIfAborted();
    // rhwp 는 빈 누름틀 안내 글자를 찍는다 → 공백으로 채운 사본으로
    const bytes = fmt === 'hwpx' ? await blankGuides(raw, signal) : raw;
    const big = await tooBigForRhwp(bytes);
    if (big) throw new Error(`문서가 너무 커서(약 ${big.toLocaleString('ko-KR')}쪽) PDF로 한 번에 만들 수 없습니다. 한글에서 쪽을 나눠 저장한 뒤 다시 시도하세요.`);
    note?.(FALLBACK_NOTE);
    return await pagesToPdf(rhwpPages(bytes, undefined, signal), onPage, signal);
  }
  if (fmt === 'image') return imageToPdf(path);
  if (!TEXT_FORMATS.has(fmt)) note?.(OFFICE_NOTE);
  return textToPdf(path, signal);
}

/** 쪽 그림으로 바꿔 넣을 보안 설정 PDF 의 쪽 수 상한 (쪽마다 그리고 JPEG 로 만들어 엔진 스레드에서 쪽당 수백 ms) */
const SECURED_MAX_PAGES = 500;

/** 쪽 그림의 폭(px): A4 세로에서 1300(약 157dpi). 크기를 아는 문서의 더 큰 쪽은 같은 해상도로 늘린다
 *  (레이어를 꺼 둔 PDF 는 대개 도면이라 A1 한 쪽이 1300px = 39dpi 면 치수를 읽을 수 없다. 화소 상한은 그리는 쪽이 본다) */
function rasterWidth(doc: PDFDocument | null, i: number): number {
  if (!doc) return 1300;
  const page = doc.getPage(i);
  const box = pageBox(page);
  const width = page.getRotation().angle % 180 ? box.height : box.width;
  return Math.max(1300, Math.round((width / A4[0]) * 1300));
}

/** pdf-lib 으로 열기 — 보안 설정 PDF 는 쪽 그림(약 150dpi JPEG)으로 다시 만든다.
 *  pages(0부터): 그 쪽만 그리고 나머지 쪽은 쪽 번호만 맞추는 빈 자리로 둔다 (한 쪽만 쓰는데 수백 쪽을 다 그리지 않게).
 *  signal: 쪽마다 취소를 본다. onSecured: 쪽 그림으로 바꿀 때 부른다 (결과에 알리게).
 *  onLost: 결과에서 잃는 것(전자서명, copy 면 책갈피도)마다 부른다 */
export async function loadPdf(bytes: Uint8Array, opt: { pages?: ReadonlySet<number>; signal?: AbortSignal; onSecured?: () => void; onLost?: (kind: PdfLoss) => void; copy?: boolean } = {}): Promise<PDFDocument> {
  let doc: PDFDocument | null = null;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    if (!/encrypt/i.test(err instanceof Error ? `${err.name} ${err.message}` : String(err))) throw err;
  }
  // 쪽 나무를 펼치기 전에 본다: 순환 나무는 영어 "Maximum call stack", 같은 가지를 겹쳐 가리킨 4KB 파일은 9만 쪽으로 펼쳐졌다
  if (doc) checkPageTree(doc, tooManyPagesOutside);
  if (opt.onLost) {
    if (opt.copy && doc && hasBookmarks(doc)) opt.onLost('bookmarks');
    if (isSigned(bytes)) opt.onLost('signature');
  }
  if (doc && !opt.copy) return doc;
  // copy: 쪽을 옮겨 새 PDF 를 만든다. 그대로 옮길 수 없는 쪽은 보안 PDF 처럼 쪽 그림으로 (옮기면 글자가 깨지거나 꺼 둔 레이어가 드러난다, pdf-safe.ts).
  // 나머지 쪽은 그대로 옮긴다(글자 복사·찾기가 되게)
  const bad = doc ? unreadablePages(doc) : null;
  if (doc && !bad!.size) return doc;
  const raster = (i: number) => !bad || bad.has(i);
  logger.info(`[pdf] ${doc ? `그대로 옮길 수 없는 ${bad!.size}쪽` : '보안 설정 PDF'} → 쪽 그림으로`);
  opt.onSecured?.();
  // 쪽 그림은 작업자(pdf-work)의 PDFium 으로: 엔진 스레드에서 열면 WASM 힙이 원본을 품고 줄지 않았다
  const out = await PDFDocument.create();
  // 그대로 둘 쪽은 레이어 상태를 고치기 전에 옮긴다
  const kept = doc ? await out.copyPages(doc, doc.getPageIndices().filter((i) => !raster(i))) : [];
  return withPdfFile(doc ? await pinHiddenLayers(doc, bytes) : bytes, async (src) => {
    const count = await pdfPageCount(src, undefined, opt.signal);
    const total = [...Array(count).keys()].filter((i) => raster(i) && (!opt.pages || opt.pages.has(i))).length;
    if (total > SECURED_MAX_PAGES) throw new Error(`${doc ? '꺼 둔 레이어가 있거나 그대로 옮길 수 없는 내용이 든' : '보안 설정이 걸린'} PDF는 쪽을 그림으로 바꿔 넣는데, ${total.toLocaleString('ko-KR')}쪽은 너무 많습니다(${SECURED_MAX_PAGES}쪽까지). ${doc ? 'PDF 프로그램에서 PDF로 인쇄한' : '보안을 푼'} 사본을 넣거나 쪽을 나눠 넣으세요.`);
    let done = 0;
    for (let n = 1; n <= count; n++) {
      opt.signal?.throwIfAborted();
      if (!raster(n - 1)) { out.addPage(kept.shift()!); continue; }
      if (opt.pages && !opt.pages.has(n - 1)) { out.addPage([1, 1]); continue; }
      const r = (await renderPdfPage({ path: src, n, width: rasterWidth(doc, n - 1), format: 'jpeg' }, opt.signal)).page!;
      const pic = await out.embedJpg(r.data);
      out.addPage([r.width, r.height]).drawImage(pic, { x: 0, y: 0, width: r.width, height: r.height });
      if (++done % 10 === 0) sendProgress({ current: done, total, message: `PDF 쪽을 그림으로 (${done}/${total})` });
    }
    return out;
  });
}

/** 이름을 고른 뒤 다른 저장이 먼저 끝나도 그 결과를 덮지 않는다. 덮기 확인은 명시한 경로에만 적용한다. */
async function savePdf(bytes: Uint8Array, opts: { name: string; source: string; output_path?: string; overwrite?: boolean }): Promise<{ path: string; backup?: string }> {
  const overwrite = !!opts.output_path && !!opts.overwrite;
  for (;;) {
    const path = outputFile(opts);
    try {
      // 저장 창에서 고른 있는 파일을 덮을 때는 편집기 저장과 같은 규칙(읽기 전용 거절, 앱이 쓴 판이 아니면 백업)
      if (overwrite) return { path, backup: await overwriteBacked(path, bytes) };
      await atomicWriteFile(path, bytes, false);
      // 저장 창에서 고른 자리에 새로 만든 파일도 앱이 쓴 판으로 적는다: 안 적으면 같은 이름으로 다시 저장할 때 앱이 방금 만든 PDF 를 .bak 으로 남기고 알렸다
      if (opts.output_path) await rememberMade(path, bytes).catch(() => undefined);
      return { path };
    } catch (err) {
      if (overwrite || (err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

export async function exportPdf(p: { path: string; output_path?: string; overwrite?: boolean }, signal?: AbortSignal): Promise<{ output_path: string; backup_path?: string; warnings?: string[] }> {
  if (formatOf(p.path) === 'pdf') throw new Error('이미 PDF 문서입니다.');
  sendProgress({ current: 0, total: 1, message: 'PDF 만드는 중' });
  const warnings: string[] = [];
  const bytes = await docToPdf(p.path, signal, (w) => warnings.push(w));
  // 취소했으면 결과 파일을 남기지 않는다
  signal?.throwIfAborted();
  const { path: outPath, backup } = await savePdf(bytes, { output_path: p.output_path, source: p.path, name: `${stemOf(p.path)}.pdf`, overwrite: p.overwrite });
  return { output_path: outPath, ...(backup ? { backup_path: backup } : {}), ...(warnings.length ? { warnings } : {}) };
}

type BundleParams = { paths: string[]; output_path?: string; watermark?: string; page_numbers?: boolean; overwrite?: boolean };
type BundleResult = { output_path: string; backup_path?: string; page_count: number; failed: BatchItemResult[]; warnings?: string[]; file_notes?: Array<{ path: string; note: string }> };

/** 합본 PDF. 넣을 문서들의 PDF 만들기는 브라우저 하나를 같이 쓴다 (파일마다 띄우지 않게) */
export async function bundlePdf(p: BundleParams, signal: AbortSignal): Promise<BundleResult> {
  return withBrowserSession(() => bundleInto(p, signal));
}

async function bundleInto(p: BundleParams, signal: AbortSignal): Promise<BundleResult> {
  // 넣는 파일 합을 넣기 전에 본다: 합본은 넣은 쪽을 모두 한 문서에 들고 있어 큰 PDF 수십·수백 개면 엔진 메모리가 합의 몇 배로 늘었다.
  // 상한은 PDF 작업과 같다 (못 읽는 파일은 0 으로 셈해 아래에서 실패로 알린다)
  const sizes = await Promise.all(p.paths.map((x) => stat(x).then((s) => s.size, () => 0)));
  const sum = sizes.reduce((a, b) => a + b, 0);
  if (sum > MAX_WORK_BYTES) {
    throw new Error(`합칠 파일이 모두 ${Math.round(sum / 1048576).toLocaleString('ko-KR')}MB라 한 번에 합치지 않습니다(${MAX_WORK_BYTES / 1048576}MB까지). 파일을 나눠 두세 번에 합본을 만들거나, 큰 PDF는 용량 줄이기를 한 뒤 넣으세요.`);
  }
  const merged = await PDFDocument.create();
  const failed: BatchItemResult[] = [];
  // 다른 방식으로 그린 문서·다시 짠 문서·쪽 그림으로 넣은 보안 PDF: 성공에 묻히지 않게 결과에 싣는다
  const warnings: string[] = [];
  // 같은 알림을 파일 경로와 함께 (화면은 경로로 줄을 찾는다: 다른 폴더의 같은 이름 파일 둘이면 이름으로는 두 줄에 같이 붙었다)
  const fileNotes: Array<{ path: string; note: string }> = [];
  const secured: string[] = [];
  /** 책갈피·전자서명을 잃은 파일 이름 (알림은 파일마다 되풀이하지 않고 한 줄에 이름을 모은다) */
  const lost: Record<PdfLoss, string[]> = { bookmarks: [], signature: [] };
  const total = p.paths.length;
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    // 수는 끝낸 파일 수: 시작할 때 i+1 을 보내면 마지막 파일을 넣는 내내 100%로 보였다(끝난 파일 알림만 i+1)
    const step = { current: i, total, message: `${basename(path)} 넣는 중 (${i + 1}/${total})` };
    sendProgress(step);
    let ok = true;
    try {
      // 알림은 이 문서를 넣은 뒤에만 싣는다 (못 넣은 문서에 "다시 짠 PDF" 알림이 붙지 않게)
      const notes: string[] = [];
      let isSecured = false;
      const gone: PdfLoss[] = [];
      // 문서 안 쪽 진행(PDF 만드는 중 n쪽)은 파일 단계 안에서: 파일 수는 그대로 두고 글만 덧붙는다
      const src = await progressScope.run(step, async () => loadPdf(await docToPdf(path, signal, (w) => notes.push(w)), { signal, copy: true, onSecured: () => { isSecured = true; }, onLost: (k) => gone.push(k) }));
      markLinkTargets(src);
      const copied = await merged.copyPages(src, src.getPageIndices());
      const destinations = new Map(copied.map((pg, i) => [i, pg.ref]));
      for (const page of copied) relink(merged, page, destinations);
      for (const page of copied) merged.addPage(page);
      warnings.push(...notes.map((w) => `${basename(path)}: ${w}`));
      fileNotes.push(...notes.map((note) => ({ path, note })), ...gone.map((k) => ({ path, note: lossNote(k) })));
      for (const k of gone) lost[k].push(basename(path));
      if (isSecured) secured.push(basename(path));
    } catch (err) {
      if (signal.aborted) throw err;
      failed.push({ path, ok: false, error: errorText(err) });
      ok = false;
    }
    sendProgress({ current: i + 1, total, message: `${basename(path)} ${ok ? '넣음' : '넣지 못함'} (${i + 1}/${total})` });
  }
  if (!merged.getPageCount()) throw new Error(`합칠 수 있는 문서가 없습니다. ${failed[0]?.error ?? ''}`.trim());
  if (p.watermark?.trim() || p.page_numbers) await stampPdf(merged, p);
  signal.throwIfAborted();
  // overwrite: 화면이 덮어쓰기를 확인한 경로. 합칠 원본 자리면 덮어쓰지 않는다
  const overwrite = !!p.overwrite && !!p.output_path && !p.paths.some((x) => sameFile(x, p.output_path!));
  // 저장(save)은 쉬어 가며 돌아 그사이 멈춤이 올 수 있다 → 바이트를 다 만든 뒤 한 번 더 보고 쓴다 (멈췄는데 파일을 쓰고 성공으로 끝났다)
  const bytes = await saveCopied(merged);
  signal.throwIfAborted();
  const { path: outPath, backup } = await savePdf(bytes, { output_path: p.output_path, source: p.paths[0], name: `${stemOf(p.paths[0])}${p.paths.length > 1 ? `_외${p.paths.length - 1}건` : ''}_합본.pdf`, overwrite });
  if (secured.length) warnings.push(securedNote(secured));
  for (const k of ['bookmarks', 'signature'] as const) if (lost[k].length) warnings.push(lossNote(k, lost[k]));
  return { output_path: outPath, ...(backup ? { backup_path: backup } : {}), page_count: merged.getPageCount(), failed, ...(warnings.length ? { warnings } : {}), ...(fileNotes.length ? { file_notes: fileNotes } : {}) };
}

export async function pdfStamp(p: { path: string; watermark?: string; page_numbers?: boolean; output_path?: string }, signal?: AbortSignal): Promise<{ output_path: string; warnings?: string[] }> {
  if (!p.watermark?.trim() && !p.page_numbers) throw new Error('워터마크 글자나 쪽번호 중 하나를 고르세요.');
  const warnings: string[] = [];
  const doc = await loadPdf(await docToPdf(p.path, signal, (w) => warnings.push(w), MAX_WORK_BYTES), { signal, onSecured: () => warnings.push(securedNote([basename(p.path)])), onLost: (k) => warnings.push(lossNote(k)) });
  await stampPdf(doc, p);
  signal?.throwIfAborted();
  const bytes = await doc.save();
  signal?.throwIfAborted();
  const { path: outPath } = await savePdf(bytes, { output_path: p.output_path, source: p.path, name: `${stemOf(p.path)}_${p.watermark?.trim() ? '워터마크' : '쪽번호'}.pdf` });
  return { output_path: outPath, ...(warnings.length ? { warnings } : {}) };
}

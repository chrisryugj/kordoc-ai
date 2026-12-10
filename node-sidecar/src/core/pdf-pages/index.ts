/** PDF 작업 화면 엔진 — 원본 열기(pdf_open)·쪽 그림(pdf_thumbs)·쪽 조립(pdf_compose)·쪽을 그림 파일로(pdf_to_images)
 *
 * 쪽 조립 하나로 합치기·쪽 뽑기·쪽 지우기·순서 바꾸기·돌리기·나누기를 다 한다: 화면이 결과 파일마다 넣을 쪽(원본·쪽 번호·더 돌릴 각)을
 * 차례로 준다. PDF 가 아닌 원본(그림·한글·워드·엑셀 …)은 export 와 같은 방법(docToPdf, 그림은 A4 한 쪽)으로 바꾼 임시 PDF 를 원본으로 쓴다.
 * 보안 설정 PDF 는 pdf-lib 이 쪽을 옮기지 못해 합본 PDF 와 같이 쪽 그림으로 넣는다(secured 로 화면에 알린다).
 */

import { saveCopied, unreadablePages } from '../export/pdf-safe.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync, type Stats } from 'node:fs';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { atomicWriteFile } from '../files/io.js';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFPage, PDFRef, PDFStream, PDFString, concatTransformationMatrix, degrees, drawObject, popGraphicsState, pushGraphicsState,
  type PDFEmbeddedPage, type PDFObject, type PDFOperator,
} from 'pdf-lib';
import { validatePath } from '../../infra/pathGuard.js';
import type { PDFiumDocument } from '@hyzyla/pdfium';
import type { PdfComposePage, PdfComposeParams, PdfComposeResult, PdfWorkSource } from '../../types/rpc-contract.js';
import { progressScope, sendProgress } from '../../infra/progress.js';
import { logger } from '../../infra/logger.js';
import { docToPdf, FALLBACK_NOTE, loadPdf } from '../export/index.js';
import { pageBox, stampPdf } from '../export/stamp.js';
import { shrinkImages } from '../pdf-shrink/index.js';
import { formatOf } from '../files/format.js';
import { dropPartial, outputDir, outputFile, resultDir, safeFileName, stemOf, uniquePath } from '../output/index.js';
import { closePdfPage, isHeavyPage, openPdf, rasterPdfPage } from '../render/pdfium.js';
import { parsePageSpec } from '../render/index.js';
import { checkPageTree, MAX_WORK_PAGES, tooManyPages } from './tree.js';

const WORK_DIR = join(tmpdir(), 'kordoc-pdf-work');
const DAY = 24 * 60 * 60 * 1000;
const isEncrypted = (err: unknown) => /encrypt/i.test(err instanceof Error ? `${err.name} ${err.message}` : String(err));
const norm = (deg: number) => (((Math.round(deg / 90) * 90) % 360) + 360) % 360;

// ── 원본 열기 ──

let swept = false;
/** 하루 지난 임시 PDF(문서 사본) 지우기 (켤 때마다 한 번). 엔진이 뜰 때도 부른다: PDF 작업을 다시 하지 않는 PC 에 사본이 계속 남지 않게.
 *  원래 파일 경로만 적은 .src 는 7일 둔다: 화면을 켜 둔 채 엔진이 다시 켜져 사본이 지워져도 원래 파일에서 다시 만들 수 있게 */
export function sweepWorkDir() {
  if (swept) return;
  swept = true;
  try {
    for (const f of readdirSync(WORK_DIR)) {
      const p = join(WORK_DIR, f);
      if (Date.now() - statSync(p).mtimeMs > (f.endsWith('.src') ? 7 * DAY : DAY)) rmSync(p, { force: true });
    }
  } catch { /* 폴더가 없으면 지울 것도 없다 */ }
}

// 크기·수정 시각만 보면 수정 시각을 지킨 채 내용만 바뀐 원본(복사로 덮음)에 옛 임시 PDF 를 다시 썼다 → 바뀐 시각(ctime)·파일 번호도 본다
const workName = (path: string, st: Stats) => `${createHash('sha1').update(`${path}\0${st.size}\0${st.mtimeMs}\0${st.ctimeMs}\0${st.ino}`).digest('hex').slice(0, 20)}.pdf`;
/** 임시 PDF 이름 → 원래 파일. 엔진이 다시 켜져도 알게 사본 옆 <이름>.src 에도 적어 둔다 */
const origins = new Map<string, string>();
const originNote = (pdf: string) => pdf.replace(/\.pdf$/, '.src');

/** 임시 PDF 를 만들 때 엔진이 알린 것(다른 방식으로 그림·다시 짬) — 여는 화면에 알린다 */
const workNotes = new Map<string, string[]>();

/** PDF 가 아닌 원본 → 임시 PDF. 같은 파일·같은 수정 시각이면 앞서 바꾼 것을 다시 쓴다.
 *  대체 렌더로 만든 사본은 다시 쓰지 않고 다음에 다시 만들어 본다 (하루 동안 칸 안 줄바꿈이 무시된 판으로 작업했다) */
async function convertedPdf(path: string, signal?: AbortSignal): Promise<string> {
  sweepWorkDir();
  const st = await stat(path);
  const out = join(WORK_DIR, workName(path, st));
  const fallbackMark = `${out}.fallback`;
  origins.set(basename(out), path);
  try {
    if (statSync(out).size > 0 && !existsSync(fallbackMark)) {
      // 엔진이 다시 켜졌으면 메모리의 알림이 없다 → 사본 옆에 적어 둔 것을 읽는다
      if (!workNotes.has(basename(out))) workNotes.set(basename(out), (await readFile(`${out}.note`, 'utf8').catch(() => '')).split('\n').filter(Boolean));
      return out;
    }
  } catch { /* 없으면 만든다 */ }
  const notes: string[] = [];
  const bytes = await docToPdf(path, signal, (w) => notes.push(w));
  mkdirSync(WORK_DIR, { recursive: true });
  await atomicWriteFile(out, bytes);
  workNotes.set(basename(out), notes);
  await writeFile(`${out}.note`, notes.join('\n'), 'utf8').catch(() => undefined);
  if (notes.includes(FALLBACK_NOTE)) await writeFile(fallbackMark, '').catch(() => undefined);
  else await rm(fallbackMark, { force: true }).catch(() => undefined);
  await writeFile(originNote(out), path, 'utf8').catch(() => undefined);
  return out;
}

const restoring = new Map<string, Promise<void>>();
/** 화면이 들고 있는 임시 PDF 가 청소(하루 지난 사본 지우기: 다른 엔진·다시 켠 엔진)로 지워졌으면 원래 파일에서 다시 만든다.
 *  원래 파일이 그 사이 바뀌었으면 화면에 놓인 쪽과 어긋나므로 다시 넣게 한다 */
function restoreWorkCopy(path: string, signal?: AbortSignal): Promise<void> {
  const name = basename(path);
  if (!/^[0-9a-f]{20}\.pdf$/.test(name) || resolve(dirname(path)).toLowerCase() !== resolve(WORK_DIR).toLowerCase() || existsSync(path)) return Promise.resolve();
  let job = restoring.get(name);
  if (!job) {
    job = (async () => {
      const noted = origins.get(name) ?? (await readFile(originNote(path), 'utf8').catch(() => '')).trim();
      if (!noted) throw new Error('PDF 작업에 쓰던 임시 사본이 지워졌습니다. 원본 파일을 다시 넣으세요.');
      const origin = validatePath(noted);
      const st = await stat(origin).catch(() => null);
      if (!st?.isFile()) throw new Error(`원래 파일(${basename(origin)})을 찾을 수 없습니다. 옮겼으면 다시 넣으세요.`);
      if (workName(origin, st) !== name) throw new Error(`원래 파일(${basename(origin)})이 그 사이 바뀌었습니다. 바뀐 쪽과 섞이지 않게 파일을 다시 넣으세요.`);
      await convertedPdf(origin, signal);
    })().finally(() => restoring.delete(name));
    restoring.set(name, job);
  }
  return job;
}

/** PDF 작업에 넣을 때 본 원본 PDF 의 크기·수정 시각. 저장할 때 그사이 바뀌었으면 멈춘다. 바뀐 판에서 쪽 번호로 뽑으면
 *  다른 쪽이 저장됐다(3쪽 중 2쪽을 지웠는데 그사이 맨 앞에 표지가 든 판으로 바뀌어 "표지, 지운 쪽"이 저장됨, 화면 그림은 옛 판) */
const seenSources = new Map<string, { size: number; mtimeMs: number }>();

/** 어느 원본인지 이름을 넣는다: 셋 가운데 하나만 바뀌어도 어느 칩을 빼야 하는지 몰랐고, 지우거나 옮긴 파일도 "바뀌었습니다" 라 했다 */
async function checkSource(path: string): Promise<void> {
  const seen = seenSources.get(resolve(path));
  if (!seen) return;
  const now = await stat(path).catch(() => null);
  if (!now) throw new Error(`PDF 작업에 넣은 원본 "${basename(path)}" 을(를) 찾을 수 없습니다. 옮겼거나 지웠으면 그 칩을 빼고 새 자리의 파일을 넣으세요.`);
  if (now.size !== seen.size || Math.abs(now.mtimeMs - seen.mtimeMs) >= 2) throw new Error(`PDF 작업에 넣은 뒤 원본 "${basename(path)}" 이(가) 바뀌었습니다. 화면의 쪽이 지금 파일과 다를 수 있어 저장하지 않았습니다. 그 칩을 빼고 다시 넣으세요.`);
}

export async function pdfOpen(p: { path: string }, signal?: AbortSignal): Promise<PdfWorkSource> {
  const converted = formatOf(p.path) !== 'pdf';
  let source = converted ? await convertedPdf(p.path, signal) : p.path;
  // 임시 사본(바꾼 PDF)은 restoreWorkCopy 가 원래 파일과 견준다
  if (!converted) {
    const st = statSync(source);
    const seen = seenSources.get(resolve(source));
    if (seen && (seen.size !== st.size || Math.abs(seen.mtimeMs - st.mtimeMs) >= 2)) {
      // 넣은 뒤 바뀐 파일을 다시 넣었다: 처음 본 판은 그대로 두고(그 판의 쪽은 저장 때 checkSource 가 멈춘다) 이 판은 임시 사본으로 떠서
      // 그 사본을 쓴다. 기억을 새 판으로 덮으면 앞서 넣은 쪽이 새 판의 같은 번호 쪽으로 저장됐다(표지를 넣은 판에서 "A2" 칩이 A1)
      const snap = join(WORK_DIR, workName(resolve(source), st));
      if (!existsSync(snap)) { mkdirSync(WORK_DIR, { recursive: true }); await atomicWriteFile(snap, await readFile(source)); }
      source = snap;
    } else seenSources.set(resolve(source), { size: st.size, mtimeMs: st.mtimeMs });
  }
  const bytes = new Uint8Array(await readFile(source));
  let doc: PDFDocument | null = null;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    if (!isEncrypted(err)) throw new Error('PDF가 손상되어 열 수 없습니다. 원본을 다시 받아 시도하세요.');
  }
  if (doc) checkPageTree(doc);
  // 그대로 옮길 수 없는 객체를 쓰는 쪽은 쪽 조립에서 쪽 그림으로 넣는다(sources): 화면에도 보안 PDF 처럼 알린다
  if (doc && unreadablePages(doc).size) doc = null;
  // 보안 PDF 도 PDFium 은 열린다 (열기 암호가 없으면). 쪽 크기를 여기서 다 읽으려고 쪽마다 불러오면 내용까지 다 풀어서, 열리는지만 본다
  const check = await openPdf(bytes).catch((err: unknown) => {
    if (err instanceof Error && /암호/.test(err.message)) throw new Error('열기 암호가 걸린 PDF는 PDF 작업에서 열 수 없습니다. 암호를 푼 사본을 저장해 넣으세요.');
    throw err;
  });
  const count = check.getPageCount();
  if (!doc && count > MAX_WORK_PAGES) { check.destroy(); throw new Error(tooManyPages(count)); }
  const r2 = (v: number) => Math.round(v * 100) / 100;
  let pages: PdfWorkSource['pages'];
  try {
    pages = doc
      ? doc.getPages().map((pg) => {
        const box = pageBox(pg);
        const turned = norm(pg.getRotation().angle) % 180 !== 0;
        return turned ? { width: r2(box.height), height: r2(box.width) } : { width: r2(box.width), height: r2(box.height) };
      })
      // 보안 PDF 는 pdf-lib 으로 크기를 못 읽어 PDFium 으로 (쪽마다 불러와 내용까지 풀지만 보안 PDF 는 드물고 대개 짧다). 아주 길면 A4 로 둔다
      : Array.from({ length: count }, (_, i) => {
        if (count > 300) return { width: 595.28, height: 841.89 };
        const pg = check.getPage(i);
        const { originalWidth, originalHeight } = pg.getOriginalSize();
        closePdfPage(pg);
        return { width: r2(originalWidth), height: r2(originalHeight) };
      });
  } finally {
    check.destroy();
  }
  const notice = converted ? workNotes.get(basename(source))?.join(' ') : undefined;
  // 쪽 수는 쪽 목록(pages)과 같은 것으로: /Count 가 실제 쪽 수와 다른 PDF 면 PDFium 은 /Count 를, pdf-lib 은 쪽 나무를 세어
  // 일괄 나누기·쪽 그림에서 쪽이 말없이 빠졌다(3쪽인데 /Count 2)
  return { source, converted, secured: !doc, page_count: doc ? pages.length : count, pages, ...(notice ? { notice } : {}) };
}

// ── 쪽 그림 ──

/** 쪽 그림은 화면이 몇십 쪽씩 여러 번 부른다 → 연 문서를 잠깐 들고 있는다. 쓰는 중인 문서는 닫지 않는다 */
interface Held { key: string; doc: PDFiumDocument; users: number; used: number }
const held = new Map<string, Held>();
const HOLD_MS = 30_000;
const HOLD_MAX = 4;
let sweepTimer: NodeJS.Timeout | null = null;

function release(h: Held) {
  h.users--;
  h.used = Date.now();
  if (!sweepTimer) {
    sweepTimer = setTimeout(() => {
      sweepTimer = null;
      closeIdle(HOLD_MS);
    }, HOLD_MS + 1000);
    sweepTimer.unref?.();
  }
}

function closeIdle(idleMs: number, keep = 0) {
  const idle = [...held.values()].filter((h) => h.users === 0 && Date.now() - h.used >= idleMs).sort((a, b) => a.used - b.used);
  for (const h of idle.slice(0, Math.max(0, idle.length - keep))) {
    held.delete(h.key);
    h.doc.destroy();
  }
  if (held.size && !sweepTimer) {
    sweepTimer = setTimeout(() => { sweepTimer = null; closeIdle(HOLD_MS); }, HOLD_MS + 1000);
    sweepTimer.unref?.();
  }
}

async function hold(path: string, signal?: AbortSignal): Promise<Held> {
  await restoreWorkCopy(path, signal);
  const st = await stat(path);
  const key = `${path}\0${st.size}\0${st.mtimeMs}`;
  let h = held.get(key);
  if (!h) {
    const doc = await openPdf(new Uint8Array(await readFile(path)));
    h = held.get(key);
    if (h) doc.destroy();
    else {
      h = { key, doc, users: 0, used: Date.now() };
      held.set(key, h);
      if (held.size > HOLD_MAX) closeIdle(0, HOLD_MAX - 1);
    }
  }
  h.users++;
  return h;
}

/** 쪽 그림(JPEG) — width 는 그림 폭(px). 고른 쪽이 많으면 앞 40쪽만 */
export async function pdfThumbs(p: { path: string; pages?: string; width?: number }, signal?: AbortSignal): Promise<{ page_count: number; pages: Array<{ page: number; data_url: string }> }> {
  const width = Math.round(Math.min(Math.max(p.width ?? 240, 80), 1600));
  const h = await hold(p.path, signal);
  try {
    const count = h.doc.getPageCount();
    const wanted = (p.pages?.trim() ? parsePageSpec(p.pages, count) : [1]).filter((n) => n <= count).slice(0, 40);
    const pages: Array<{ page: number; data_url: string }> = [];
    for (const n of wanted) {
      signal?.throwIfAborted();
      // 그림이 너무 큰 쪽은 빈 자리로 (화면은 받지 못한 쪽을 다시 묻지 않는다). 쪽 조립은 그리지 않고 옮겨서 그대로 된다
      const r = await rasterPdfPage(h.doc, n, width, 'jpeg', 78).catch((err: unknown) => {
        if (!isHeavyPage(err)) throw err;
        logger.warn(`[pdf_thumbs] ${err instanceof Error ? err.message : err}`);
        return null;
      });
      if (r) pages.push({ page: n, data_url: `data:image/jpeg;base64,${r.data.toString('base64')}` });
    }
    return { page_count: count, pages };
  } finally {
    release(h);
  }
}

// ── 쪽 조립 ──

/** 쪽 목록에서 원본마다 쓰는 쪽(0부터) */
function neededPages(pages: PdfComposePage[]): Map<string, Set<number>> {
  const need = new Map<string, Set<number>>();
  for (const it of pages) if (!('blank' in it)) need.set(it.path, (need.get(it.path) ?? new Set()).add(it.page - 1));
  return need;
}

/** 원본마다 한 번만 연다 (보안 PDF 는 쪽 그림으로 다시 만든 것: need 에 든 쪽만 그린다) */
function sources(signal?: AbortSignal, need?: Map<string, Set<number>>) {
  const docs = new Map<string, Promise<PDFDocument>>();
  const secured: string[] = [];
  const open = (path: string) => {
    let d = docs.get(path);
    if (!d) {
      d = restoreWorkCopy(path, signal).then(() => checkSource(path)).then(() => readFile(path)).then(async (buf) => {
        const bytes = new Uint8Array(buf);
        return loadPdf(bytes, { pages: need?.get(path), signal, copy: true, onSecured: () => secured.push(path) });
      });
      docs.set(path, d);
    }
    return d;
  };
  return { open, secured };
}

const A4 = { w: 595.28, h: 841.89 };

/** 쪽 차례대로 새 PDF. 원본 하나에서 쪽을 한 번에 옮겨야 글꼴·그림을 쪽마다 따로 싣지 않는다.
 *  fitA4: 모든 쪽을 A4(보이는 방향대로 세로·가로)에 맞춰 가운데 놓는다 (크기가 제각각인 스캔·영수증) */
async function buildPdf(pages: PdfComposePage[], src: ReturnType<typeof sources>, fitA4 = false, annots?: AnnotCount): Promise<PDFDocument> {
  const out = await PDFDocument.create();
  const order = new Map<string, number[]>();
  for (const it of pages) {
    if ('blank' in it) continue;
    const doc = await src.open(it.path);
    if (!Number.isInteger(it.page) || it.page < 1 || it.page > doc.getPageCount()) throw new Error(`없는 쪽입니다 (${it.page}쪽). 원본이 바뀌었으면 다시 넣으세요.`);
    order.set(it.path, [...(order.get(it.path) ?? []), it.page - 1]);
  }
  if (fitA4) return buildFitted(out, pages, src, order, annots);
  // 원본마다 한 번에, 같은 쪽은 한 번만 옮긴다. 같은 쪽을 또 넣으면(복제) 옮긴 쪽 사전만 복사하고 내용·주석 배열을 새로 만든다:
  // 회차마다 다시 옮기면 그 쪽의 그림·글꼴이 회차마다 실려 1MB 그림 쪽 3장이 3.27MB 였다. 내용 배열을 쪽마다 따로 두어 쪽 번호·워터마크도 겹치지 않는다
  const uniq = new Map<string, number[]>();
  for (const it of pages) {
    if ('blank' in it) continue;
    const a = uniq.get(it.path) ?? [];
    if (!a.includes(it.page - 1)) a.push(it.page - 1);
    uniq.set(it.path, a);
  }
  const copied = new Map<string, Map<number, PDFPage>>();
  /** 옮긴 쪽의 원래 각: 같은 쪽을 또 넣으면(복제) 이미 돌린 사본을 복제해 각이 두 번 더해졌다([90, 90] → [90, 180]) */
  const baseAngle = new Map<PDFPage, number>();
  for (const [path, idx] of uniq) {
    const doc = await src.open(path);
    markLinkTargets(doc);
    const got = await out.copyPages(doc, idx);
    copied.set(path, new Map(idx.map((x, k) => [x, got[k]])));
    for (const pg of got) baseAngle.set(pg, pg.getRotation().angle);
  }
  const used = new Set<PDFPage>();
  const placed: Array<{ page: PDFPage; path: string }> = [];
  pages.forEach((it) => {
    if ('blank' in it) {
      out.addPage([Math.max(72, it.blank.width), Math.max(72, it.blank.height)]);
      return;
    }
    const first = copied.get(it.path)!.get(it.page - 1)!;
    const page = used.has(first) ? clonePage(out, first) : first;
    used.add(first);
    // 각은 원래 각에서 회차마다 (복제한 사본이 앞 회차에서 돌린 각을 물려받는다)
    page.setRotation(degrees(norm((baseAngle.get(first) ?? 0) + (it.rotate ?? 0))));
    out.addPage(page);
    placed.push({ page, path: it.path });
  });
  const where = new Map<string, PDFRef>();
  for (const [path, m] of copied) for (const [i, pg] of m) where.set(`${path}\u0000${i}`, pg.ref);
  for (const { page, path } of placed) relink(out, page, path, where, annots);
  return out;
}

// ── 문서 안 링크(목차 링크) ──
// 쪽을 옮기면 링크 대상 쪽(쪽 참조)이 쪽 나무 밖 사본으로 따라와 저장할 때 버려져, 문서 안 링크가 모두 죽었다(123쪽 표준안 105개 → 0, 알림 없음).
// 옮기기 전에 원본 쪽 링크의 대상(이름 붙은 대상은 풀어서)을 쪽 번호 표지로 바꿔 두고, 결과에서 그 쪽이 있으면 결과 쪽으로 다시 잇는다.
// 결과에 없는 쪽을 가리키는 링크는 빼고 그 수를 알린다
const LINK_MARK = 'kordoc-page:';
const marked = new WeakSet<PDFDocument>();

/** 이름 붙은 대상 → 대상 배열 (옛 /Dests 사전, /Names /Dests 이름 나무) */
function namedDest(doc: PDFDocument, name: string): PDFArray | undefined {
  const asArray = (v: PDFObject | undefined): PDFArray | undefined => {
    const o = v instanceof PDFRef ? doc.context.lookup(v) : v;
    if (o instanceof PDFArray) return o;
    if (o instanceof PDFDict) { const d = o.get(PDFName.of('D')); const r = d instanceof PDFRef ? doc.context.lookup(d) : d; return r instanceof PDFArray ? r : undefined; }
    return undefined;
  };
  const old = doc.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict);
  const hit = old?.get(PDFName.of(name));
  if (hit) return asArray(hit);
  const tree = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('Dests'), PDFDict);
  const walk = (node: PDFDict | undefined, depth: number): PDFArray | undefined => {
    if (!node || depth > 32) return undefined;
    const names = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    if (names) for (let i = 0; i + 1 < names.size(); i += 2) {
      const k = names.lookup(i);
      if ((k instanceof PDFString || k instanceof PDFHexString) && k.decodeText() === name) return asArray(names.get(i + 1));
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) { const r = walk(kids.lookupMaybe(i, PDFDict), depth + 1); if (r) return r; }
    return undefined;
  };
  return walk(tree, 0);
}

/** 링크 주석의 대상 자리: /Dest 또는 /A(GoTo) 의 /D */
function destSlot(a: PDFDict): { holder: PDFDict; key: PDFName } | undefined {
  if (a.get(PDFName.of('Dest'))) return { holder: a, key: PDFName.of('Dest') };
  const act = a.lookupMaybe(PDFName.of('A'), PDFDict);
  if (act && act.get(PDFName.of('S'))?.toString() === '/GoTo' && act.get(PDFName.of('D'))) return { holder: act, key: PDFName.of('D') };
  return undefined;
}

function markLinkTargets(doc: PDFDocument): void {
  if (marked.has(doc)) return;
  marked.add(doc);
  const index = new Map(doc.getPages().map((p, i) => [p.ref.toString(), i]));
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    for (let k = 0; annots && k < annots.size(); k++) {
      const a = annots.lookupMaybe(k, PDFDict);
      const slot = a && destSlot(a);
      if (!slot) continue;
      const v = slot.holder.get(slot.key);
      const o = v instanceof PDFRef ? doc.context.lookup(v) : v;
      const arr = o instanceof PDFArray ? o : o instanceof PDFString || o instanceof PDFHexString ? namedDest(doc, o.decodeText()) : o instanceof PDFName ? namedDest(doc, o.decodeText()) : undefined;
      const first = arr?.get(0);
      const at = first instanceof PDFRef ? index.get(first.toString()) : undefined;
      if (!arr || at === undefined) continue;
      // 대상 배열은 여러 링크·이름이 같이 쓸 수 있어 새 배열로
      slot.holder.set(slot.key, doc.context.obj([PDFString.of(`${LINK_MARK}${at}`), ...arr.asArray().slice(1)]));
    }
  }
}

/** 결과 쪽의 표지 링크를 결과 쪽으로 다시 잇는다. 결과에 없는 쪽을 가리키면 링크를 빼고 센다 */
function relink(out: PDFDocument, page: PDFPage, path: string, where: Map<string, PDFRef>, count?: AnnotCount): void {
  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (!annots) return;
  const keep: PDFObject[] = [];
  for (let k = 0; k < annots.size(); k++) {
    const a = annots.lookupMaybe(k, PDFDict);
    const slot = a && destSlot(a);
    const arr = slot?.holder.lookupMaybe(slot.key, PDFArray);
    const first = arr?.get(0);
    const m = first instanceof PDFString ? first.decodeText() : '';
    if (!arr || !m.startsWith(LINK_MARK)) { keep.push(annots.get(k)); continue; }
    const target = where.get(`${path}\u0000${Number(m.slice(LINK_MARK.length))}`);
    if (target) { arr.set(0, target); keep.push(annots.get(k)); } else if (count) count.links++;
  }
  if (keep.length !== annots.size()) page.node.set(PDFName.of('Annots'), out.context.obj(keep));
}

/** 이미 옮긴 쪽의 사본 쪽: 쪽 사전을 복사하고(자원·그림·글꼴은 같이 쓴다) 내용·주석 배열만 새로 만든다 */
function clonePage(out: PDFDocument, page: PDFPage): PDFPage {
  const node = page.node.clone(out.context);
  for (const name of ['Contents', 'Annots']) {
    const v = node.get(PDFName.of(name));
    const arr = v instanceof PDFRef ? out.context.lookup(v) : v;
    if (arr instanceof PDFArray) node.set(PDFName.of(name), out.context.obj(arr.asArray()));
  }
  return PDFPage.of(node, out.context.register(node), out);
}

export interface AnnotCount { drawn: number; dropped: number; links: number }
const flattened = new WeakMap<PDFPage, AnnotCount>();
const nameOf = (o: PDFObject | undefined) => (o instanceof PDFName ? o.decodeText() : undefined);
const numsOf = (o: PDFObject | undefined) => (o instanceof PDFArray ? o.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : NaN)) : []);

/** 입력 칸 값이 있는가 (값은 칸 자신이나 위 칸에 든다) */
function hasValue(d: PDFDict): boolean {
  for (let cur: PDFDict | undefined = d, n = 0; cur && n < 8; cur = cur.lookupMaybe(PDFName.of('Parent'), PDFDict), n++) {
    const v = cur.lookup(PDFName.of('V'));
    if (v) return nameOf(v) !== 'Off' && v.toString() !== '()' && v.toString() !== '<>';
  }
  return false;
}

/** 쪽의 주석(입력 칸·체크·메모·도장 …)을 쪽 내용으로 굳힌다. embedPages 는 쪽 내용만 옮겨 주석을 버리기 때문이다.
 *  주석마다 보이는 모양(/AP /N, 체크는 /AS 상태)을 주석 자리(/Rect)에 맞춰 그린다(모양의 BBox·Matrix → Rect).
 *  숨긴 것(Hidden·NoView)과 펼친 메모 창(Popup)은 원래 안 보여 넘긴다. 모양이 없어 못 그린 것·링크는 세어 알린다 */
function flattenAnnots(page: PDFPage): AnnotCount {
  const done = flattened.get(page);
  if (done) return done;
  const count: AnnotCount = { drawn: 0, dropped: 0, links: 0 };
  flattened.set(page, count);
  const annots = page.node.Annots();
  if (!annots?.size()) return count;
  const ctx = page.doc.context;
  const ops: PDFOperator[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const a = annots.lookup(i);
    if (!(a instanceof PDFDict)) continue;
    const sub = nameOf(a.lookup(PDFName.of('Subtype')));
    const flags = a.lookup(PDFName.of('F'));
    if ((flags instanceof PDFNumber ? flags.asNumber() : 0) & (2 | 32) || sub === 'Popup') continue;
    if (sub === 'Link') { count.links++; continue; }
    const ap = a.lookup(PDFName.of('AP'));
    let ref = ap instanceof PDFDict ? ap.get(PDFName.of('N')) : undefined;
    let obj = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
    if (obj instanceof PDFDict) {
      // 체크·단추: 상태(/AS)마다 모양이 따로. 그 상태의 모양이 없으면 원래 아무것도 안 보인다
      const state = a.lookup(PDFName.of('AS'));
      ref = state instanceof PDFName ? obj.get(state) : undefined;
      obj = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
      if (!obj) continue;
    }
    const rect = numsOf(a.lookup(PDFName.of('Rect')));
    if (!(obj instanceof PDFStream) || rect.length !== 4 || rect.some((v) => !Number.isFinite(v))) {
      // 모양이 없는 빈 입력 칸은 원래 아무것도 안 보인다
      if (sub === 'Widget' && !ap && !hasValue(a)) continue;
      count.dropped++;
      continue;
    }
    const box = numsOf(obj.dict.lookup(PDFName.of('BBox')));
    const m = numsOf(obj.dict.lookup(PDFName.of('Matrix')));
    const [ma, mb, mc, md, me, mf] = m.length === 6 && m.every(Number.isFinite) ? m : [1, 0, 0, 1, 0, 0];
    if (box.length !== 4 || box.some((v) => !Number.isFinite(v))) { count.dropped++; continue; }
    const corners = [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]].map(([x, y]) => [ma * x + mc * y + me, mb * x + md * y + mf]);
    const bx0 = Math.min(...corners.map((c) => c[0])), bx1 = Math.max(...corners.map((c) => c[0]));
    const by0 = Math.min(...corners.map((c) => c[1])), by1 = Math.max(...corners.map((c) => c[1]));
    const [rx0, rx1] = [Math.min(rect[0], rect[2]), Math.max(rect[0], rect[2])];
    const [ry0, ry1] = [Math.min(rect[1], rect[3]), Math.max(rect[1], rect[3])];
    if (bx1 - bx0 <= 0 || by1 - by0 <= 0 || rx1 - rx0 <= 0 || ry1 - ry0 <= 0) continue; // 넓이가 없으면 보이는 것도 없다
    if (!obj.dict.has(PDFName.of('Subtype'))) obj.dict.set(PDFName.of('Subtype'), PDFName.of('Form'));
    const key = page.node.newXObject('Annot', ref instanceof PDFRef ? ref : ctx.register(obj));
    const sx = (rx1 - rx0) / (bx1 - bx0);
    const sy = (ry1 - ry0) / (by1 - by0);
    ops.push(pushGraphicsState(), concatTransformationMatrix(sx, 0, 0, sy, rx0 - bx0 * sx, ry0 - by0 * sy), drawObject(key), popGraphicsState());
    count.drawn++;
  }
  // 앞 내용은 pdf-lib 이 q … Q 로 감싸 둔다(불러온 쪽은 autoNormalizeCTM): 원래 내용이 바꿔 둔 좌표계가 주석 자리를 밀지 않는다
  if (ops.length) page.pushOperators(...ops);
  return count;
}

/** A4 에 맞추기: 원본 쪽을 그림처럼 넣고(embedPages, 원본마다 한 번) 돌린 각까지 반영해 가운데에.
 *  embedPages 는 주석을 옮기지 않아 입력 칸 값·체크·메모가 사라진다 → 넣기 전에 쪽 내용으로 굳힌다(annots 에 센다) */
async function buildFitted(out: PDFDocument, pages: PdfComposePage[], src: ReturnType<typeof sources>, order: Map<string, number[]>, annots?: AnnotCount): Promise<PDFDocument> {
  const embedded = new Map<string, PDFEmbeddedPage[]>();
  for (const [path, idx] of order) {
    const doc = await src.open(path);
    const pgs = idx.map((i) => doc.getPage(i));
    for (const pg of new Set(pgs)) {
      const c = flattenAnnots(pg);
      if (annots) { annots.drawn += c.drawn; annots.dropped += c.dropped; annots.links += c.links; }
      // 내용(/Contents)이 없는 쪽(이 화면이 넣은 빈 쪽)은 빈 내용을 넣어 둔다: embedPages 가 "Can't embed page with missing Contents" 로 실패했다
      if (!pg.node.get(PDFName.of('Contents'))) pg.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream('')));
    }
    const boxes = pgs.map((pg) => { const c = pageBox(pg); return { left: c.x, bottom: c.y, right: c.x + c.width, top: c.y + c.height }; });
    embedded.set(path, await out.embedPages(pgs, boxes));
  }
  for (const it of pages) {
    if ('blank' in it) {
      out.addPage(it.blank.width > it.blank.height ? [A4.h, A4.w] : [A4.w, A4.h]);
      continue;
    }
    const doc = await src.open(it.path);
    const emb = embedded.get(it.path)!.shift()!;
    const r = norm(doc.getPage(it.page - 1).getRotation().angle + (it.rotate ?? 0));
    const { width: w, height: h } = emb;
    const [sw, sh] = r % 180 ? [h, w] : [w, h];
    const [pw, ph] = sw > sh ? [A4.h, A4.w] : [A4.w, A4.h];
    const s = Math.min(pw / sw, ph / sh);
    const ox = (pw - sw * s) / 2;
    const oy = (ph - sh * s) / 2;
    // 쪽의 /Rotate 는 시계 방향: 그림을 -r 만큼 돌리고 돌린 뒤 왼쪽 아래가 (ox, oy) 에 오게
    const [x, y] = r === 0 ? [ox, oy] : r === 90 ? [ox, oy + w * s] : r === 180 ? [ox + w * s, oy + h * s] : [ox + h * s, oy];
    out.addPage([pw, ph]).drawPage(emb, { x, y, xScale: s, yScale: s, rotate: degrees(-r) });
  }
  return out;
}

/** A4 에 맞추며 굳히거나 못 넣은 주석 → 화면 알림 */
function annotNotice(c: AnnotCount): string | undefined {
  const s: string[] = [];
  if (c.drawn) s.push(`입력 칸·메모 ${c.drawn}개는 A4에 맞추며 쪽에 그려 넣어, 결과 PDF에서는 고쳐 쓸 수 없습니다`);
  if (c.dropped) s.push(`모양 정보가 없는 입력 칸·메모 ${c.dropped}개는 결과에 들어가지 않았습니다. 그대로 두려면 "A4로 맞추기"를 끄고 저장하세요`);
  if (c.links) s.push(`누르면 열리던 링크 ${c.links}개는 결과에서 눌리지 않습니다`);
  return s.length ? `${s.join('. ')}.` : undefined;
}

/** 쓴 원본 가운데 책갈피(목차)가 있던 것: 쪽을 옮기면 책갈피는 따라오지 않아 말없이 사라졌다 → 알린다 */
async function bookmarkNote(pages: PdfComposePage[], src: ReturnType<typeof sources>): Promise<string | undefined> {
  let n = 0;
  for (const path of new Set(pages.flatMap((it) => ('blank' in it ? [] : [it.path])))) {
    const doc = await src.open(path);
    if (doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict)?.get(PDFName.of('First'))) n++;
  }
  return n ? `원본 PDF의 책갈피는 결과에 옮기지 않았습니다(책갈피가 있던 원본 ${n}개). 책갈피가 필요하면 PDF 프로그램에서 다시 만드세요.` : undefined;
}

export async function pdfCompose(p: PdfComposeParams, signal: AbortSignal): Promise<PdfComposeResult> {
  if (!p.outputs.length || p.outputs.some((o) => !o.pages.length)) throw new Error('저장할 쪽이 없습니다. 쪽을 하나 이상 남기세요.');
  const src = sources(signal, neededPages(p.outputs.flatMap((o) => o.pages)));
  const dir = p.output_dir ? outputDir({ output_dir: p.output_dir }) : undefined;
  // 여러 파일로 나누면 "<이름>_나누기" 새 폴더에 (우클릭 나누기와 같게). 원본 폴더에 바로 쓰면 다시 나눌 때 앞 조각과 "_01 (2)" 가 섞였다
  const group = p.outputs.length > 1 && p.outputs.every((o) => !o.output_path)
    ? resultDir(join(dir ?? outputDir({ source: p.source }), `${safeFileName(p.source ? stemOf(p.source) : '', 'PDF')}_나누기`))
    : undefined;
  const results: PdfComposeResult['outputs'] = [];
  /** 이번에 새로 만든 파일만 (덮어쓰기로 바꾼 기존 파일은 지우면 옛 내용도 새 내용도 없어진다) */
  const created: string[] = [];
  try {
    for (const [i, o] of p.outputs.entries()) {
      signal.throwIfAborted();
      const step = { current: i + 1, total: p.outputs.length, message: `PDF 만드는 중 (${i + 1}/${p.outputs.length})` };
      if (p.outputs.length > 1) sendProgress(step);
      // 파일 안 진행(보안 PDF 쪽을 그림으로 10/12)은 파일 수를 그대로 두고 글만 덧붙인다: 섞이면 막대가 1/12 → 10/12 → 2/12 로 오갔다
      const one = async () => {
        const annots: AnnotCount = { drawn: 0, dropped: 0, links: 0 };
        const out = await buildPdf(o.pages, src, p.fit_a4, annots);
        if (p.watermark?.trim() || p.page_numbers) await stampPdf(out, p);
        let bytes = await saveCopied(out);
        if (p.shrink) {
          const r = await shrinkImages(bytes, p.shrink, signal);
          if (r.bytes.length < bytes.length) bytes = r.bytes;
        }
        const name = `${safeFileName(o.name?.replace(/\.pdf$/i, '') ?? '', p.source ? stemOf(p.source) : 'PDF')}.pdf`;
        // 앞 결과를 이미 써 두었으니 같은 이름은 outputFile 이 (2) 로 피한다
        // 폴더에 지어 쓰는 이름은 잡아 두고(빈 파일) 쓴다: 다 만든 뒤 쓰기 직전에 고르면 동시에 한 저장이 같은 이름을 골라 한 파일을 덮었다
        const path = o.output_path
          ? outputFile({ output_path: o.output_path, name, overwrite: p.overwrite })
          : outputFile({ output_dir: group?.path ?? dir, source: p.source, name, claim: true });
        const fresh = !o.output_path || !existsSync(path);
        if (fresh) created.push(path);
        signal.throwIfAborted();
        await atomicWriteFile(path, bytes);
        const notice = [annotNotice(annots), await bookmarkNote(o.pages, src)].filter(Boolean).join(' ');
        results.push({ output_path: path, page_count: out.getPageCount(), bytes: bytes.length, ...(notice ? { notice } : {}) });
      };
      await (p.outputs.length > 1 ? progressScope.run(step, one) : one());
    }
  } catch (err) {
    // 여러 파일로 나눠 저장하다 멈추거나 실패하면 이번에 쓴 파일을 지운다 (화면은 응답을 못 받아 모르고, 다시 하면 "_01 (2)" 가 섞였다).
    // 폴더는 사용자가 고른 곳일 수 있어 지우지 않는다
    for (const f of created) {
      try { unlinkSync(f); } catch { /* 지우지 못한 파일은 둔다 (rmSync 는 Node 24.13 에서 한글 폴더 안 파일에 엔진째 죽었다) */ }
    }
    group?.release(true);
    throw err;
  }
  group?.release(false);
  return { outputs: results, secured: src.secured };
}

// ── 쪽을 그림 파일로 ──

/** path(+pages) 의 쪽, 또는 items(PDF 작업 화면의 쪽 차례·돌린 각) 를 그림 파일로. 이름·기본 폴더는 source(없으면 path) */
export async function pdfToImages(
  p: { path?: string; pages?: string; items?: PdfComposePage[]; format?: 'png' | 'jpg'; dpi?: number; output_dir?: string; source?: string },
  signal?: AbortSignal,
): Promise<{ output_dir: string; files: string[] }> {
  const original = p.source ?? p.path;
  if (!original) throw new Error('그림으로 바꿀 문서를 고르세요.');
  let bytes: Uint8Array;
  if (p.items?.length) bytes = await (await buildPdf(p.items, sources(signal, neededPages(p.items)))).save();
  else if (p.path) bytes = new Uint8Array(await readFile(formatOf(p.path) === 'pdf' ? p.path : await convertedPdf(p.path, signal)));
  else throw new Error('그림으로 바꿀 쪽이 없습니다.');
  const doc = await openPdf(bytes).catch((err: unknown) => {
    if (err instanceof Error && /암호/.test(err.message)) throw new Error('열기 암호가 걸린 PDF는 그림으로 바꿀 수 없습니다. 암호를 푼 사본을 저장해 다시 해 보세요.');
    throw err;
  });
  try {
    const count = doc.getPageCount();
    const wanted = p.pages?.trim() && !p.items?.length ? parsePageSpec(p.pages, count) : Array.from({ length: count }, (_, i) => i + 1);
    if (!wanted.length) throw new Error(`고른 쪽이 문서에 없습니다. 이 문서는 ${count}쪽입니다.`);
    const dpi = Math.min(Math.max(p.dpi ?? 150, 72), 300);
    const jpg = p.format === 'jpg';
    const stem = stemOf(original);
    const dir = uniquePath(join(p.output_dir ? outputDir({ output_dir: p.output_dir }) : outputDir({ source: original }), safeFileName(`${stem}_그림`)));
    mkdirSync(dir, { recursive: true });
    const digits = Math.max(2, String(count).length);
    const files: string[] = [];
    try {
      for (const [i, n] of wanted.entries()) {
        signal?.throwIfAborted();
        sendProgress({ current: i + 1, total: wanted.length, message: `쪽을 그림으로 (${i + 1}/${wanted.length})` });
        const page = doc.getPage(n - 1);
        const r = await rasterPdfPage(doc, n, Math.round((page.getOriginalSize().originalWidth / 72) * dpi), jpg ? 'jpeg' : 'png', 90, page, dpi / 72);
        const file = join(dir, `${safeFileName(stem)}_${String(n).padStart(digits, '0')}.${jpg ? 'jpg' : 'png'}`);
        files.push(file);
        await writeFile(file, r.data);
      }
    } catch (err) {
      // 멈추거나 쓰다 실패하면 반쯤 만든 그림을 남기지 않는다
      await dropPartial(files, dir);
      throw err;
    }
    return { output_dir: dir, files };
  } finally {
    doc.destroy();
  }
}

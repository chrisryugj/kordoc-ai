/** PDF 작업 화면의 원본 살피기(pdf_open 의 쪽 수·크기)와 쪽 그림(pdf_thumbs)을 작업자 스레드 하나에서 한다
 *
 * PDFium WASM 힙은 원본을 통째로 품고 한 번 커지면 줄지 않는다: 300MB 스캔 PDF 를 엔진 스레드에서 열면 RSS 가 1.4GB(파일의 4.7배)로 올라
 * 문서를 놓은 뒤에도 그대로였다. 작업자는 요청이 끊기고 HOLD_MS 가 지나면 끝나 메모리를 함께 놓는다(쪽 미리보기 작업자와 같은 방식).
 * pdf-lib 으로 쪽 나무·크기를 읽는 일도 작업자에서 한다(큰 파일을 푸는 동안 엔진이 멈추지 않게).
 * 작업자는 요청을 겹쳐 받는다: 멈춘 요청은 쪽 사이에서 그만둬 다음 요청이 그 뒤에 줄 서지 않는다.
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { readGlyphs, type PdfGlyphs } from './glyphs.js';
import { checkPageTree, fixPageCounts, MAX_WORK_BYTES, MAX_WORK_PAGES, tooManyPages } from './tree.js';
import type { PDFiumDocument } from '@hyzyla/pdfium';
import type { PdfWorkSource } from '../../types/rpc-contract.js';
import { registerJob, runJob, type JobHandle } from '../../infra/worker.js';
import { logger } from '../../infra/logger.js';
import { unreadablePages } from '../export/pdf-safe.js';
import { pageBox } from '../export/stamp.js';
import { closePdfPage, isHeavyPage, openPdf, rasterPdfPage } from '../render/pdfium.js';
import { parsePageSpec } from '../render/index.js';

const JOB = 'pdf-work';
/** 연 문서를 들고 있는 시간: 화면은 쪽 그림을 몇십 쪽씩 여러 번 부른다. 작업자도 마지막 답 뒤 이만큼(+1초) 쉬면 끝낸다 */
export const HOLD_MS = 30_000;
const HOLD_MAX = 4;
/** 들고 있는 원본 크기 합의 상한: PDFium WASM 힙은 2GB 에서 abort 하고 원본을 통째로 품는다(450MB PDF 여섯 번 열기에 RSS 3.2GB 뒤 abort).
 *  넘으면 새 문서를 열기 전에 쉬는 문서를 오래된 것부터 놓는다 */
const HOLD_BYTES = 1024 * 1024 * 1024;
/** 쪽 수(/Count)를 실제 쪽 나무와 견줘 볼 PDF 크기 상한 */
const COUNT_CHECK_BYTES = 64 * 1024 * 1024;

/** /Count 가 실제 쪽 수(pdf-lib 이 나무를 센 수)와 다르면 고친 PDF 바이트, 같거나 못 읽으면 null */
async function countFixed(bytes: Uint8Array, pdfiumCount: number): Promise<Uint8Array | null> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    checkPageTree(doc);
    if (doc.getPageCount() === pdfiumCount || !fixPageCounts(doc)) return null;
    return await doc.save({ useObjectStreams: false });
  } catch {
    return null;
  }
}

/** PDFium 이 WASM 안에서 죽은 꼴: 그 뒤로는 같은 라이브러리의 모든 문서가 틀리거나 멈춘다 → 작업자째 새로 띄운다 */
const PDFIUM_BROKEN = /Aborted\(|abort\(\)|table index is out of bounds|memory access out of bounds|unreachable|RuntimeError/i;
const BROKEN_NOTE = '큰 PDF 의 쪽을 그리다 PDF 처리 메모리가 모자랐습니다. 열어 둔 큰 PDF 를 몇 개 빼고 다시 해 보세요.';

const isEncrypted = (err: unknown) => /encrypt/i.test(err instanceof Error ? `${err.name} ${err.message}` : String(err));
const norm = (deg: number) => (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
const DAMAGED = 'PDF가 손상되어 열 수 없습니다. 원본을 다시 받아 시도하세요.';
const DAMAGED_PAGES = 'PDF의 쪽 정보(쪽 목록·쪽 크기)가 손상되어 열 수 없습니다. PDF 보기 프로그램에서 열리면 다른 이름으로 저장하거나 PDF로 인쇄한 사본을 넣으세요.';

// ── 작업자 쪽: 연 PDFium 문서를 잠깐 들고 있는다. 쓰는 중인 문서는 닫지 않는다 ──

interface Held { key: string; doc: PDFiumDocument; users: number; used: number; size: number }

function holder() {
  const held = new Map<string, Held>();
  let sweepTimer: NodeJS.Timeout | null = null;
  /** 쉬는 문서를 오래된 것부터 놓아 들고 있는 크기 합을 limit 아래로 */
  const fitBytes = (limit: number) => {
    let total = [...held.values()].reduce((n, h) => n + h.size, 0);
    for (const h of [...held.values()].filter((x) => x.users === 0).sort((a, b) => a.used - b.used)) {
      if (total <= limit) break;
      held.delete(h.key);
      h.doc.destroy();
      total -= h.size;
    }
  };
  const closeIdle = (idleMs: number, keep = 0) => {
    const idle = [...held.values()].filter((h) => h.users === 0 && Date.now() - h.used >= idleMs).sort((a, b) => a.used - b.used);
    for (const h of idle.slice(0, Math.max(0, idle.length - keep))) {
      held.delete(h.key);
      h.doc.destroy();
    }
    if (held.size && !sweepTimer) {
      sweepTimer = setTimeout(() => { sweepTimer = null; closeIdle(HOLD_MS); }, HOLD_MS + 1000);
      sweepTimer.unref?.();
    }
  };
  return {
    async hold(path: string, bytes?: Uint8Array, password?: string): Promise<Held> {
      const st = await stat(path);
      const key = `${path}\0${st.size}\0${st.mtimeMs}\0${st.ctimeMs}\0${st.ino}\0${password ?? ''}`;
      let h = held.get(key);
      if (!h) {
        fitBytes(Math.max(0, HOLD_BYTES - st.size));
        const src = bytes ?? new Uint8Array(await readFile(path));
        let doc = await openPdf(src, password);
        // 쪽 나무의 /Count 가 실제 쪽 수와 다르면 고친 사본으로 다시 연다 (PDFium 은 /Count 만 믿어 쪽이 빠졌다).
        // pdf-lib 으로 한 번 더 읽어야 해서 크지 않은 PDF 만 (드문 손상이라 큰 파일까지 늘 두 번 읽지 않는다)
        if (!password && st.size <= COUNT_CHECK_BYTES) {
          const fixed = await countFixed(src, doc.getPageCount());
          if (fixed) { doc.destroy(); doc = await openPdf(fixed); }
        }
        h = held.get(key);
        if (h) doc.destroy();
        else {
          h = { key, doc, users: 0, used: Date.now(), size: st.size };
          held.set(key, h);
          if (held.size > HOLD_MAX) closeIdle(0, HOLD_MAX - 1);
        }
      }
      h.users++;
      return h;
    },
    release(h: Held) {
      h.users--;
      h.used = Date.now();
      if (!sweepTimer) {
        sweepTimer = setTimeout(() => { sweepTimer = null; closeIdle(HOLD_MS); }, HOLD_MS + 1000);
        sweepTimer.unref?.();
      }
    },
  };
}
type Holder = ReturnType<typeof holder>;

type Inspected = Pick<PdfWorkSource, 'secured' | 'page_count' | 'pages'> & { sha256: string };

/** 원본의 쪽 수·보이는 방향 크기(pt). 보안 PDF·그대로 옮길 수 없는 객체를 쓰는 PDF 는 secured */
async function inspect(cache: Holder, path: string): Promise<Inspected> {
  const bytes = await readFile(path);
  let doc: PDFDocument | null = null;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    if (!isEncrypted(err)) throw new Error(DAMAGED);
  }
  const r2 = (v: number) => Math.round(v * 100) / 100;
  let pages: PdfWorkSource['pages'] | null = null;
  try {
    if (doc) checkPageTree(doc);
    // 그대로 옮길 수 없는 객체를 쓰는 쪽은 쪽 조립에서 쪽 그림으로 넣는다(sources): 화면에도 보안 PDF 처럼 알린다
    if (doc && unreadablePages(doc).size) doc = null;
    if (doc) {
      pages = doc.getPages().map((pg) => {
        const box = pageBox(pg);
        const turned = norm(pg.getRotation().angle) % 180 !== 0;
        return turned ? { width: r2(box.height), height: r2(box.width) } : { width: r2(box.width), height: r2(box.height) };
      });
      doc = null;
    }
  } catch (err) {
    // 우리 안내(한국어)는 그대로. pdf-lib 의 영어 오류(쪽 크기가 숫자가 아님 "Expected instance of PDFNumber", 잘린 파일의
    // "Cannot read properties of undefined")는 손상 안내로
    if (err instanceof Error && /[가-힣]/.test(err.message)) throw err;
    throw new Error(DAMAGED_PAGES);
  }
  const secured = !pages;
  // 보안 PDF 도 PDFium 은 열린다 (열기 암호가 없으면). 연 문서는 들고 있어 바로 뒤의 쪽 그림이 다시 읽지 않는다
  const h = await cache.hold(path, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)).catch((err: unknown) => {
    if (err instanceof Error && /암호/.test(err.message)) throw new Error('열기 암호가 걸린 PDF는 PDF 작업에서 열 수 없습니다. 암호를 푼 사본을 저장해 넣으세요.');
    throw err;
  });
  try {
    const count = h.doc.getPageCount();
    if (!pages && count > MAX_WORK_PAGES) throw new Error(tooManyPages(count));
    // 보안 PDF 는 pdf-lib 으로 크기를 못 읽어 PDFium 으로 (쪽마다 불러와 내용까지 풀지만 보안 PDF 는 드물고 대개 짧다). 아주 길면 A4 로 둔다
    pages ??= Array.from({ length: count }, (_, i) => {
      if (count > 300) return { width: 595.28, height: 841.89 };
      const pg = h.doc.getPage(i);
      const { originalWidth, originalHeight } = pg.getOriginalSize();
      closePdfPage(pg);
      return { width: r2(originalWidth), height: r2(originalHeight) };
    });
    // 쪽 수는 쪽 목록(pages)과 같은 것으로: /Count 가 실제 쪽 수와 다른 PDF 면 PDFium 은 /Count 를, pdf-lib 은 쪽 나무를 세어
    // 일괄 나누기·쪽 그림에서 쪽이 말없이 빠졌다(3쪽인데 /Count 2)
    return { secured, page_count: pages.length, pages, sha256: createHash('sha256').update(bytes).digest('hex') };
  } finally {
    cache.release(h);
  }
}

type ThumbsReq = { path: string; pages?: string; width?: number };
type Thumbs = { page_count: number; pages: Array<{ page: number; data_url: string }> };

/** 쪽 그림(JPEG): width 는 그림 폭(px). 고른 쪽이 많으면 앞 40쪽만 */
async function thumbs(cache: Holder, p: ThumbsReq, stop: () => void): Promise<Thumbs> {
  const width = Math.round(Math.min(Math.max(p.width ?? 240, 80), 1600));
  const h = await cache.hold(p.path);
  try {
    const count = h.doc.getPageCount();
    const wanted = (p.pages?.trim() ? parsePageSpec(p.pages, count) : [1]).filter((n) => n <= count).slice(0, 40);
    const pages: Thumbs['pages'] = [];
    for (const n of wanted) {
      stop();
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
    cache.release(h);
  }
}

/** 쪽 하나 그리기(n 이 없으면 쪽 수만). 폭은 width(px) 또는 dpi(쪽 폭 pt 에서 셈, 배율도 dpi 까지).
 *  skipHeavy: 그림이 너무 큰 쪽은 오류 대신 data 없이 (미리보기는 빈 자리로 둔다) */
type RenderReq = { path: string; password?: string; n?: number; width?: number; dpi?: number; format?: 'png' | 'jpeg'; quality?: number; skipHeavy?: boolean };
export type Rendered = { page_count: number; page?: { data: Buffer; width: number; height: number; pxWidth: number; pxHeight: number } | null };

async function render(cache: Holder, p: RenderReq): Promise<Rendered> {
  const h = await cache.hold(p.path, undefined, p.password);
  try {
    const count = h.doc.getPageCount();
    if (!p.n) return { page_count: count };
    if (p.n < 1 || p.n > count) throw new Error(`고른 쪽이 문서에 없습니다. 이 문서는 ${count}쪽입니다.`);
    const pg = h.doc.getPage(p.n - 1);
    const width = p.dpi ? Math.round((pg.getOriginalSize().originalWidth / 72) * p.dpi) : (p.width ?? 1000);
    const r = await rasterPdfPage(h.doc, p.n, width, p.format ?? 'png', p.quality ?? 85, pg, p.dpi ? p.dpi / 72 : undefined).catch((err: unknown) => {
      if (!p.skipHeavy || !isHeavyPage(err)) throw err;
      logger.warn(`[pdf-work] ${err instanceof Error ? err.message : err}`);
      return null;
    });
    return { page_count: count, page: r && { data: r.data, width: r.width, height: r.height, pxWidth: r.pxWidth, pxHeight: r.pxHeight } };
  } finally {
    cache.release(h);
  }
}

/** 쪽마다 글 (PDFium 이 읽은 그대로) */
async function texts(cache: Holder, path: string, stop: () => void): Promise<string[]> {
  const h = await cache.hold(path);
  try {
    const out: string[] = [];
    for (let i = 0; i < h.doc.getPageCount(); i++) {
      stop();
      const pg = h.doc.getPage(i);
      try { out.push(pg.getText()); } finally { closePdfPage(pg); }
    }
    return out;
  } finally {
    cache.release(h);
  }
}

/** 쪽마다 글자 상자 (나란히 비교) */
async function glyphs(cache: Holder, path: string, stop: () => void): Promise<PdfGlyphs | string> {
  const h = await cache.hold(path);
  try {
    return await readGlyphs(h.doc, stop);
  } finally {
    cache.release(h);
  }
}

type Req =
  | { op: 'inspect'; id: number; path: string }
  | ({ op: 'thumbs'; id: number } & ThumbsReq)
  | ({ op: 'render'; id: number } & RenderReq)
  | { op: 'texts'; id: number; path: string }
  | { op: 'glyphs'; id: number; path: string }
  | { op: 'cancel'; id: number };
type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string; code?: string };

registerJob(JOB, async (_data: unknown, port) => {
  const cache = holder();
  const cancelled = new Set<number>();
  for (;;) {
    const req = (await port.next()) as Req | 'next' | undefined;
    if (!req || req === 'next') continue;
    if (req.op === 'cancel') { cancelled.add(req.id); continue; }
    const stop = () => { if (cancelled.has(req.id)) throw new DOMException('작업을 취소했습니다', 'AbortError'); };
    // 기다리지 않고 다음 요청을 받는다: 멈춘 요청의 cancel 이 그 요청이 끝나기 전에 닿게
    const run = req.op === 'inspect' ? inspect(cache, req.path)
      : req.op === 'render' ? render(cache, req)
        : req.op === 'texts' ? texts(cache, req.path, stop)
          : req.op === 'glyphs' ? glyphs(cache, req.path, stop)
            : thumbs(cache, req, stop);
    void (run as Promise<unknown>).then(
      (value) => port.send({ id: req.id, ok: true, value } satisfies Reply),
      // 오류 code(그림이 너무 큰 쪽 등)도 넘긴다: 받는 쪽이 code 로 가른다
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        // PDFium 이 WASM 안에서 죽었으면 영어 오류 대신 할 일을, 받는 쪽은 작업자를 새로 띄운다(그대로 두면 다음 요청이 4분 넘게 돌았다)
        if (PDFIUM_BROKEN.test(msg)) port.send({ id: req.id, ok: false, error: BROKEN_NOTE, code: 'PDFIUM_BROKEN' } satisfies Reply);
        else port.send({ id: req.id, ok: false, error: msg, code: (err as { code?: string })?.code } satisfies Reply);
      },
    ).finally(() => cancelled.delete(req.id));
  }
});

// ── 주 스레드 쪽 ──

let job: JobHandle<unknown> | null = null;
let seq = 0;
const waits = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let idleTimer: NodeJS.Timeout | undefined;

function worker(): JobHandle<unknown> {
  if (job) return job;
  const mine = runJob<unknown>(JOB, null, {
    onMessage: (m: Reply) => {
      const w = waits.get(m.id);
      if (!w) return;
      waits.delete(m.id);
      if (m.ok) w.resolve(m.value);
      else w.reject(Object.assign(new Error(m.error), m.code ? { code: m.code } : {}));
      if (!m.ok && m.code === 'PDFIUM_BROKEN' && job === mine) endWorker(new Error(BROKEN_NOTE));
    },
  });
  job = mine;
  // 작업자가 끝나면(메모리 부족 등) 기다리던 것을 모두 그 까닭으로 실패시킨다
  mine.result.then(
    () => { if (job === mine) endWorker(new Error('PDF 작업 처리가 멈췄습니다. 다시 해 보세요.')); },
    (err: unknown) => { if (job === mine) endWorker(err instanceof Error ? err : new Error(String(err))); },
  );
  return mine;
}

function endWorker(err: Error) {
  const j = job;
  job = null;
  clearTimeout(idleTimer);
  j?.stop();
  const pending = [...waits.values()];
  waits.clear();
  pending.forEach((w) => w.reject(err));
}

/** 기다리는 요청이 없으면 HOLD_MS 뒤 작업자를 끝낸다 (들고 있던 문서·PDFium 힙을 함께 놓는다) */
function idleLater() {
  clearTimeout(idleTimer);
  if (waits.size || !job) return;
  idleTimer = setTimeout(() => { if (!waits.size && job) endWorker(new Error('PDF 작업 처리를 쉬어 끝냈습니다. 다시 해 보세요.')); }, HOLD_MS + 1000);
  idleTimer.unref?.();
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

function ask<T>(req: WithoutId<Exclude<Req, { op: 'cancel' }>>, signal?: AbortSignal): Promise<T> {
  clearTimeout(idleTimer);
  const id = ++seq;
  const w = worker();
  return new Promise<T>((resolve, reject) => {
    const settled = () => { signal?.removeEventListener('abort', onAbort); idleLater(); };
    const onAbort = () => {
      if (!waits.delete(id)) return;
      w.next({ op: 'cancel', id } satisfies Req);
      settled();
      reject(signal!.reason ?? new DOMException('작업을 취소했습니다', 'AbortError'));
    };
    waits.set(id, {
      resolve: (v) => { settled(); resolve(v as T); },
      reject: (e) => { settled(); reject(e); },
    });
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    w.next({ ...req, id });
  });
}

export const inspectPdf = (path: string, signal?: AbortSignal) => ask<Inspected>({ op: 'inspect', path }, signal);
export const thumbsOf = (p: ThumbsReq, signal?: AbortSignal) => ask<Thumbs>({ op: 'thumbs', ...p }, signal);

/** 작업자가 열 PDF 의 크기 상한을 본다 (작업자 메모리가 파일의 약 3배) */
async function checkBytes(path: string): Promise<void> {
  const size = (await stat(path)).size;
  if (size > MAX_WORK_BYTES) throw new Error(`${Math.round(size / 1048576).toLocaleString('ko-KR')}MB PDF는 쪽을 그리지 않습니다(${MAX_WORK_BYTES / 1048576}MB까지). PDF 용량 줄이기를 하거나 PDF 프로그램에서 쪽을 나눠 저장한 뒤 다시 해 보세요.`);
}

/** 쪽 그림·쪽 수·쪽 글을 엔진 스레드 대신 작업자의 PDFium 으로. 엔진 스레드에서 열면 WASM 힙이 원본을 통째로 품고 줄지 않아
 *  150MB PDF 한 쪽을 그림 파일로 저장한 뒤 엔진 RSS 가 212 → 693MB(GC 뒤에도) 였다 */
export async function pdfPageCount(path: string, password?: string, signal?: AbortSignal): Promise<number> {
  await checkBytes(path);
  return (await ask<Rendered>({ op: 'render', path, password }, signal)).page_count;
}
export async function renderPdfPage(p: RenderReq & { n: number }, signal?: AbortSignal): Promise<Rendered> {
  await checkBytes(p.path);
  const r = await ask<Rendered>({ op: 'render', ...p }, signal);
  // 작업자에서 넘어온 그림은 Uint8Array 다: 받는 쪽(sharp·toString('base64'))은 Buffer 를 쓴다
  if (r.page) r.page.data = Buffer.from(r.page.data.buffer, r.page.data.byteOffset, r.page.data.byteLength);
  return r;
}
export async function pdfPageTexts(path: string, signal?: AbortSignal): Promise<string[]> {
  await checkBytes(path);
  return ask<string[]>({ op: 'texts', path }, signal);
}
/** 글자 상자. 크기 상한은 부르는 쪽(comparator/visual)이 대조표 안내와 함께 본다 */
export const pdfGlyphs = (path: string, signal?: AbortSignal) => ask<PdfGlyphs | string>({ op: 'glyphs', path }, signal);

/** 바이트로만 있는 PDF(한글을 바꾼 PDF·쪽 조립 결과)를 작업자가 열 수 있게 임시 파일로 두고 run 뒤 지운다 */
export async function withPdfFile<T>(bytes: Uint8Array, run: (path: string) => Promise<T>): Promise<T> {
  const dir = join(tmpdir(), 'kordoc-pdf-work');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `r-${randomUUID()}.pdf`);
  await writeFile(path, bytes);
  try {
    return await run(path);
  } finally {
    await rm(path, { force: true }).catch(() => undefined);
  }
}
/** 작업자가 떠 있는지 (시험용) */
export const pdfWorkStats = (): { worker: boolean; waiting: number } => ({ worker: !!job, waiting: waits.size });

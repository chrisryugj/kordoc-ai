/** 한글 문서 쪽 미리보기 (preview_open·preview_pages·preview_close) — kordoc 으로 한 번 조판해 두고 쪽 SVG 를 꺼낸다
 *
 * 쪽 다듬기·쪽 찾기가 쓰는 조판과 같아 미리보기 쪽 수가 그 결과와 맞는다(한컴 PDF 쪽 수 대조는 CLAUDE.md "쪽 맞춤 다듬기").
 * render_pages(kordoc renderDocument)는 부를 때마다 문서 전체를 다시 짜서 쪽을 넘길 때마다 같은 일을 되풀이했다.
 * 조판은 작업자 스레드 하나(PREVIEW_JOB)가 맡고 문서를 몇 개 들고 있는다: 주 스레드는 그동안에도 다른 요청을 받는다.
 * 아무도 안 보는 문서는 잠시 뒤 놓고, 들고 있는 문서가 없으면 작업자도 끝낸다.
 */

import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { registerJob, runJob, type JobHandle } from '../../infra/worker.js';
import type { RenderScene } from 'kordoc';
import { formatOf } from '../files/format.js';
import { logger } from '../../infra/logger.js';

const PREVIEW_JOB = 'kordoc-preview';
/** 작업자가 들고 있는 문서 수 상한 (넘으면 아무도 안 보는 것부터 놓는다) */
const MAX_DOCS = 4;
/** 아무도 안 보게 된 문서를 놓기까지 (문서 탭을 오가며 다시 볼 때 다시 짜지 않게) */
const LINGER_MS = 60_000;
/** 한 번에 꺼낼 쪽 수 상한 */
const MAX_PAGES_PER_CALL = 12;
/** layoutDocument 가 없는 kordoc: 한 번 다시 짤 때 함께 그려 둘 쪽 수 (쪽을 넘길 때마다 다시 짜지 않게) */
const AHEAD = 8;
/** layoutDocument 가 없는 kordoc: 그려 둔 쪽 SVG 를 들고 있을 글자 수 상한 (문서마다).
 *  그림이 든 쪽 SVG 는 그림을 base64 로 품는다: 31쪽 11MB 문서는 전 쪽 SVG 가 31MB, 장면만이면 6MB */
const HOLD_CHARS = 8_000_000;

interface Meta { page_count: number; sizes: number[] }
type Req =
  | { op: 'open'; id: number; key: string; bytes: Uint8Array; password?: string }
  | { op: 'pages'; id: number; key: string; pages: number[] }
  | { op: 'drop'; key: string };
type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

/** 한 번 짠 문서: 장면(쪽 크기·영역)과 쪽 SVG 그리기 */
interface Laid { scene: RenderScene; draw(pages: number[]): Promise<Map<number, string>> }

/**
 * kordoc 조판 한 번. HWP 는 HWPX 로 바꿔 짠다(한컴 PDF 짝 HWP 1,172개: HWPX 로 1,158 · 바로 1,145. 2단 시험지는 바로 짜면 오른쪽 단을
 * 새 쪽으로 못 세 절반 쪽이 됐다 — kordoc 4.25.43 부터는 kordoc 이 스스로 한다). 바꾸지 못하면 HWP 그대로.
 * layoutDocument(4.25.43~)는 장면에서 쪽 SVG 를 그때그때 만든다. 없는 kordoc 은 고른 쪽만 그리는 조판(renderDocumentToScene pages)을
 * 그때마다 다시 하고, 그린 쪽은 HOLD_CHARS 까지만 들고 있는다(전 쪽 SVG 를 들면 그림 든 문서 넷에 수백 MB). first: 첫 조판에서 함께 그릴 쪽
 */
async function layout(bytes: Uint8Array, password: string | undefined, first: number[]): Promise<Laid> {
  const k = await import('kordoc');
  let src = bytes;
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    try { src = await k.hwpToHwpx(bytes, password ? { password } : undefined); } catch { src = bytes; }
  }
  // HWPX 로 바꾼 사본은 암호가 풀려 있다
  const opts = password && src === bytes ? { password } : {};
  const buf = Buffer.from(src);
  const lay = (k as unknown as { layoutDocument?: (b: Buffer, o: object) => Promise<{ scene: RenderScene; pageSvg(n: number): string | undefined }> }).layoutDocument;
  if (lay) {
    const d = await lay(buf, opts);
    return { scene: d.scene, draw: async (ns) => new Map(ns.map((n) => [n, d.pageSvg(n) ?? ''])) };
  }
  const r = await k.renderDocumentToScene(buf, { ...opts, pages: first });
  const count = r.scene.pages.length;
  // 그린 쪽 (넣은 차례 = 오래된 차례, 다시 쓰면 뒤로)
  const kept = new Map<number, string>();
  let chars = 0;
  const keep = (n: number, svg: string) => {
    const old = kept.get(n);
    if (old !== undefined) { kept.delete(n); chars -= old.length; }
    kept.set(n, svg);
    chars += svg.length;
    for (const [m, s] of kept) {
      if (chars <= HOLD_CHARS || kept.size <= 1) break;
      kept.delete(m);
      chars -= s.length;
    }
  };
  r.pageSvgs.forEach((svg, n) => keep(n, svg));
  // 첫 조판에서 그린 쪽은 첫 draw 까지 그대로 둔다: 상한에 밀려 kept 에서 빠졌어도 다시 짜지 않게 (그림 든 문서의 쪽 묶음)
  let early: Map<number, string> | null = r.pageSvgs;
  return {
    scene: r.scene,
    async draw(ns) {
      const out = new Map<number, string>();
      const miss: number[] = [];
      for (const n of ns) {
        const svg = early?.get(n) ?? kept.get(n);
        if (svg === undefined) miss.push(n);
        else { out.set(n, svg); keep(n, svg); }
      }
      early = null;
      if (miss.length) {
        // 한 쪽씩 달라고 하는 미리보기는 뒤 몇 쪽도 함께 그려 둔다
        const last = Math.max(...miss);
        const extra = miss.length < AHEAD ? Array.from({ length: AHEAD - miss.length }, (_, i) => last + 1 + i).filter((n) => n <= count && !kept.has(n)) : [];
        const got = await k.renderDocumentToScene(buf, { ...opts, pages: [...miss, ...extra] });
        for (const n of miss) out.set(n, got.pageSvgs.get(n) ?? '');
        got.pageSvgs.forEach((svg, n) => keep(n, svg));
      }
      return out;
    },
  };
}

registerJob(PREVIEW_JOB, async (_data: unknown, port) => {
  const docs = new Map<string, Laid>();
  for (;;) {
    const req = (await port.next()) as Req | 'next' | undefined;
    if (!req || req === 'next') continue;
    if (req.op === 'drop') { docs.delete(req.key); continue; }
    try {
      if (req.op === 'open') {
        const doc = await layout(req.bytes, req.password, Array.from({ length: AHEAD }, (_, i) => i + 1));
        docs.set(req.key, doc);
        const meta: Meta = { page_count: doc.scene.pages.length, sizes: doc.scene.pages.flatMap((p) => [p.width, p.height]) };
        port.send({ id: req.id, ok: true, value: meta } satisfies Reply);
      } else {
        const doc = docs.get(req.key);
        if (!doc) throw new Error('PREVIEW_GONE');
        const svgs = await doc.draw(req.pages);
        port.send({ id: req.id, ok: true, value: req.pages.map((page) => ({ page, svg: svgs.get(page) ?? '' })) } satisfies Reply);
      }
    } catch (err) {
      port.send({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies Reply);
    }
  }
});

interface Held { key: string; meta: Promise<Meta>; refs: number; lingerTimer?: ReturnType<typeof setTimeout>; settled: boolean }

let job: JobHandle<unknown> | null = null;
let seq = 0;
const waits = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const held = new Map<string, Held>();

function worker(): JobHandle<unknown> {
  if (job) return job;
  const mine = runJob<unknown>(PREVIEW_JOB, null, {
    onMessage: (m: Reply) => {
      const w = waits.get(m.id);
      if (!w) return;
      waits.delete(m.id);
      if (m.ok) w.resolve(m.value);
      else w.reject(new Error(m.error));
    },
  });
  job = mine;
  // 작업자가 끝나면(메모리 부족 등) 기다리던 것을 모두 실패로, 들고 있던 문서도 잊는다
  mine.result.catch(() => {}).finally(() => { if (job === mine) forget(new Error('미리보기 작업이 멈췄습니다. 문서를 다시 열어 보세요.')); });
  return mine;
}

/** 작업자를 끝내고 기다리던 것·들고 있던 문서를 모두 잊는다 */
function forget(err: Error) {
  const j = job;
  job = null;
  j?.stop();
  waits.forEach((w) => w.reject(err));
  waits.clear();
  held.forEach((h) => clearTimeout(h.lingerTimer));
  held.clear();
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

function ask<T>(req: WithoutId<Extract<Req, { id: number }>>, signal?: AbortSignal): Promise<T> {
  const id = ++seq;
  const w = worker();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => { if (waits.delete(id)) reject(signal!.reason ?? new DOMException('작업을 취소했습니다', 'AbortError')); };
    waits.set(id, {
      resolve: (v) => { signal?.removeEventListener('abort', onAbort); resolve(v as T); },
      reject: (e) => { signal?.removeEventListener('abort', onAbort); reject(e); },
    });
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    w.next({ ...req, id });
  });
}

function drop(key: string) {
  const h = held.get(key);
  if (!h) return;
  clearTimeout(h.lingerTimer);
  held.delete(key);
  job?.next({ op: 'drop', key } satisfies Req);
  // 들고 있는 문서가 없으면 작업자를 끝내 메모리를 놓는다
  if (!held.size && !waits.size && job) forget(new Error('PREVIEW_GONE'));
}

/** 상한을 넘으면 아무도 안 보는 문서부터 놓는다 (Map 은 넣은 차례 = 오래된 차례) */
function trim() {
  for (const [key, h] of held) {
    if (held.size <= MAX_DOCS) break;
    if (h.refs === 0 && h.settled) drop(key);
  }
}

/** 파일 내용·암호로 정하는 열쇠 — 같은 판을 두 화면이 열면 한 번만 짠다 */
function keyOf(bytes: Uint8Array, password?: string): string {
  return createHash('sha1').update(bytes).update(`\0${password ?? ''}`).digest('hex').slice(0, 20);
}

export async function previewOpen(p: { path?: string; data_b64?: string; password?: string }, signal?: AbortSignal): Promise<Meta & { id: string }> {
  if (!p.path && !p.data_b64) throw new Error('미리 볼 문서가 없습니다.');
  if (p.path) {
    const fmt = formatOf(p.path);
    if (fmt !== 'hwp' && fmt !== 'hwpx') throw new Error('NO_LAYOUT: 한글 문서(HWP·HWPX)만 이 방식으로 미리 봅니다.');
    await stat(p.path);
  }
  const bytes = p.data_b64 ? new Uint8Array(Buffer.from(p.data_b64, 'base64')) : new Uint8Array(await readFile(p.path!));
  signal?.throwIfAborted();
  const key = keyOf(bytes, p.password);
  let h = held.get(key);
  if (h) {
    // 다시 쓰는 문서는 가장 최근 것으로 (오래된 차례에서 뒤로)
    held.delete(key);
    held.set(key, h);
  } else {
    const fresh: Held = { key, refs: 0, settled: false, meta: Promise.resolve(null as unknown as Meta) };
    fresh.meta = ask<Meta>({ op: 'open', key, bytes, ...(p.password ? { password: p.password } : {}) }).finally(() => { fresh.settled = true; });
    fresh.meta.catch(() => {
      if (held.get(key) !== fresh) return;
      held.delete(key);
      // 열기에 실패한 문서만 있었다면 작업자를 끝낸다 (깨진 문서 하나에 스레드와 80MB 가 남았다)
      if (!held.size && !waits.size && job) forget(new Error('PREVIEW_GONE'));
    });
    held.set(key, fresh);
    h = fresh;
  }
  h.refs++;
  clearTimeout(h.lingerTimer);
  try {
    const meta = await abortable(h.meta, signal);
    trim();
    return { id: key, ...meta };
  } catch (err) {
    previewClose({ id: key });
    // 아무도 기다리지 않는 조판이 아직 돌면(아주 큰 문서를 닫음) 작업자째 끝낸다: 다음 문서가 그 뒤에 줄 서지 않게.
    // 다른 문서를 보고 있거나 짜는 중이면 끝내지 않고(그 문서까지 닫혔다) 짜기가 끝나는 대로 이 문서만 놓는다
    if ((err as { name?: string })?.name === 'AbortError' && !h.settled && h.refs === 0 && held.get(key) === h) {
      const busy = [...held.values()].some((x) => x !== h && (x.refs > 0 || !x.settled));
      if (!busy) forget(new Error('PREVIEW_GONE: 미리보기를 닫았습니다. 문서를 다시 열어 보세요.'));
      else h.meta.then(() => { if (held.get(key) === h && h.refs === 0) drop(key); }, () => {});
    }
    throw readable(err);
  }
}

export async function previewPages(p: { id: string; pages: number[] }, signal?: AbortSignal): Promise<{ pages: Array<{ page: number; svg: string }> }> {
  const h = held.get(p.id);
  if (!h) throw new Error('PREVIEW_GONE: 미리보기를 닫았습니다. 문서를 다시 열어 보세요.');
  const meta = await h.meta;
  const pages = [...new Set(p.pages)].filter((n) => Number.isInteger(n) && n >= 1 && n <= meta.page_count).slice(0, MAX_PAGES_PER_CALL);
  if (!pages.length) return { pages: [] };
  return { pages: await ask<Array<{ page: number; svg: string }>>({ op: 'pages', key: p.id, pages }, signal) };
}

/** 들고 있는 문서 수와 작업자가 떠 있는지 (시험·엔진 점검용) */
export const previewStats = (): { docs: number; worker: boolean } => ({ docs: held.size, worker: !!job });

/** 화면이 다 봤다 — 잠시 뒤 놓는다(그사이 다시 열면 그대로 쓴다) */
export function previewClose(p: { id: string }): { ok: true } {
  const h = held.get(p.id);
  if (h && --h.refs <= 0) {
    h.refs = 0;
    clearTimeout(h.lingerTimer);
    h.lingerTimer = setTimeout(() => { if (held.get(p.id) === h && h.refs === 0) drop(p.id); }, LINGER_MS);
    h.lingerTimer.unref?.();
  }
  return { ok: true };
}

type Page = { svg: string; width: number; height: number };

/** 이보다 큰 문서는 쪽 흘리기도 작업자 스레드에서 (조판 동안 엔진이 멈추지 않게). 바이트가 작아도 쪽이 많을 수 있어(1.1MB 763쪽 HWP) 낮게 잡는다:
 *  PDF 만들기·쪽 글 뽑기는 기다리는 일이라 작업자를 띄우는 0.5초가 아깝지 않다 */
const WORKER_BYTES = 256 * 1024;
/** kordoc 쪽 크기는 pt, 쪽 SVG 를 PDF 로 찍는 쪽(pagesHtml)은 96dpi px 을 받는다 */
const PX = 96 / 72;
/** 쪽 SVG 를 한 번에 그릴 쪽 수 (layoutDocument 가 없는 kordoc 은 묶음마다 다시 짠다: 1,952쪽 20번 · 묶음 메모리는 이만큼만) */
const CHUNK = 100;

async function* pagesHere(bytes: Uint8Array, password?: string): AsyncGenerator<Page> {
  const doc = await layout(bytes, password, Array.from({ length: CHUNK }, (_, i) => i + 1));
  const all = doc.scene.pages;
  for (let i = 0; i < all.length; i += CHUNK) {
    const part = all.slice(i, i + CHUNK);
    const svgs = await doc.draw(part.map((sp) => sp.page));
    for (const sp of part) yield { svg: svgs.get(sp.page) ?? '', width: sp.width * PX, height: sp.height * PX };
  }
}

registerJob('kordoc-pages', async ({ bytes, password }: { bytes: Uint8Array; password?: string }, port) => {
  for await (const p of pagesHere(bytes, password)) {
    port.send(p);
    await port.next();
  }
});

/** 한글 문서 쪽 SVG 를 차례로 (PDF 만들기·나란히 비교). 쪽 크기는 px(96dpi). 큰 문서는 작업자에서, 취소하면 바로 멈춘다 */
export async function* kordocPages(bytes: Uint8Array, password?: string, signal?: AbortSignal): AsyncGenerator<Page> {
  if (bytes.length < WORKER_BYTES) {
    yield* pagesHere(bytes, password);
    return;
  }
  const queue: Page[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  let failure: unknown;
  const ping = () => { const w = wake; wake = undefined; w?.(); };
  const handle = runJob<void>('kordoc-pages', { bytes, password }, { signal, onMessage: (p: Page) => { queue.push(p); ping(); } });
  handle.result.then(() => { finished = true; ping(); }, (err: unknown) => { failure = err; finished = true; ping(); });
  try {
    for (;;) {
      if (queue.length) {
        yield queue.shift()!;
        handle.next();
      } else if (failure) throw failure;
      else if (finished) return;
      else await new Promise<void>((r) => { wake = r; });
    }
  } finally {
    handle.stop();
  }
}

function abortable<T>(pr: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pr;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('작업을 취소했습니다', 'AbortError'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    pr.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** kordoc 오류(영어·내부 말)를 화면에 보일 말로. 화면은 NO_LAYOUT 이면 글 보기로 넘어간다 */
function readable(err: unknown): unknown {
  if ((err as { name?: string })?.name === 'AbortError') return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (/^(NO_LAYOUT|PREVIEW_GONE)/.test(msg)) return err;
  logger.warn(`[preview] kordoc 조판 실패: ${msg}`);
  if (/암호|password|encrypt/i.test(msg)) return new Error('NO_LAYOUT: 암호가 걸린 문서라 쪽 모양을 그리지 못했습니다. 글 보기로 확인하세요.');
  return new Error('NO_LAYOUT: 이 문서는 쪽 모양 미리보기를 만들지 못했습니다. 글 보기로 확인하세요.');
}

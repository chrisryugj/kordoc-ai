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
import { formatOf } from '../files/format.js';
import { logger } from '../../infra/logger.js';
import { zipXmlBytes } from '../files/zip-read.js';

const PREVIEW_JOB = 'kordoc-preview';
/** 작업자가 들고 있는 문서 수 상한 (넘으면 아무도 안 보는 것부터 놓는다) */
const MAX_DOCS = 4;
/** 들고 있는 문서 원본 크기 합 상한. 넘으면 아무도 안 보는 문서를 오래된 것부터 놓는다(새 문서를 짜기 전에).
 *  수만 보면 그림 많은 큰 문서 넷(합 287MB)을 넘겨 볼 때 작업자가 넷의 조판을 함께 들어 2.6GB 였다.
 *  조판은 그림을 data URI 심볼로 풀어 든다(kordoc layoutDocument): 원본 크기가 들고 있는 메모리를 가장 잘 말한다 */
const MAX_HELD_BYTES = 64 * 1024 * 1024;
/** 아무도 안 보게 된 문서를 놓기까지 (문서 탭을 오가며 다시 볼 때 다시 짜지 않게) */
const LINGER_MS = 60_000;
/** 한 번에 꺼낼 쪽 수 상한 */
const MAX_PAGES_PER_CALL = 12;

interface Meta { page_count: number; sizes: number[] }
type Req =
  | { op: 'open'; id: number; key: string; bytes: Uint8Array; password?: string }
  | { op: 'pages'; id: number; key: string; pages: number[] }
  | { op: 'drop'; key: string }
  /** 아직 줄에 선 열기를 뺀다 (이미 짜는 중이면 그대로 끝까지) */
  | { op: 'cancel'; id: number };
type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

/** 한 번 짠 문서: 들고 있는 것은 장면(쪽 크기·영역)뿐이고 쪽 SVG 는 꺼낼 때 만든다 (293쪽 문서 약 12MB) */
type Laid = Awaited<ReturnType<typeof import('kordoc')['layoutDocument']>>;

/** kordoc 조판 한 번. HWP 는 kordoc 이 HWPX 로 바꿔 짠다(한컴 PDF 짝 HWP 1,172개: HWPX 로 1,158 · 레코드 그대로 1,145) */
async function layout(bytes: Uint8Array, password?: string): Promise<Laid> {
  const { layoutDocument } = await import('kordoc');
  return layoutDocument(Buffer.from(bytes), password ? { password } : {});
}

/** 줄에서 뺀 열기의 답 (화면은 이미 그 열기를 기다리지 않는다) */
const CANCELLED = 'PREVIEW_CANCELLED';

registerJob(PREVIEW_JOB, async (_data: unknown, port) => {
  const docs = new Map<string, Laid>();
  // 요청은 받는 대로 줄에 세우고 차례로 한다. 받기와 하기를 나눠, 짜는 동안 온 cancel 이 아직 줄에 선 열기를 뺀다:
  // 넘겨 본(열자마자 끊은) 문서들의 조판이 줄에 남아 마지막에 연 문서가 그 뒤에 섰다
  const queue: Exclude<Req, { op: 'cancel' }>[] = [];
  let busy = false;
  const work = async () => {
    if (busy) return;
    busy = true;
    while (queue.length) {
      const req = queue.shift()!;
      if (req.op === 'drop') { docs.delete(req.key); continue; }
      try {
        if (req.op === 'open') {
          const doc = await layout(req.bytes, req.password);
          docs.set(req.key, doc);
          const meta: Meta = { page_count: doc.scene.pages.length, sizes: doc.scene.pages.flatMap((p) => [p.width, p.height]) };
          port.send({ id: req.id, ok: true, value: meta } satisfies Reply);
        } else {
          const doc = docs.get(req.key);
          if (!doc) throw new Error('PREVIEW_GONE');
          port.send({ id: req.id, ok: true, value: req.pages.map((page) => ({ page, svg: doc.pageSvg(page) ?? '' })) } satisfies Reply);
        }
      } catch (err) {
        port.send({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies Reply);
      }
      // 짜는 동안 온 메시지(cancel)를 받고 나서 다음 차례로
      await new Promise((r) => setImmediate(r));
    }
    busy = false;
  };
  for (;;) {
    const req = (await port.next()) as Req | 'next' | undefined;
    if (!req || req === 'next') continue;
    if (req.op === 'cancel') {
      const at = queue.findIndex((q) => q.op === 'open' && q.id === req.id);      if (at >= 0) {
        queue.splice(at, 1);
        port.send({ id: req.id, ok: false, error: CANCELLED } satisfies Reply);
      }
      continue;
    }
    queue.push(req);
    void work();
  }
});

/** openId: 작업자에 보낸 열기 요청 번호, cancelled: 끊은 열기라 줄에서 빼 달라고 보냄 (다시 열면 새로 연다) */
interface Held { key: string; meta: Promise<Meta>; refs: number; lingerTimer?: ReturnType<typeof setTimeout>; settled: boolean; openId?: number; cancelled?: boolean; ok?: boolean; bytes: number }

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

function ask<T>(req: WithoutId<Exclude<Extract<Req, { id: number }>, { op: 'cancel' }>>, signal?: AbortSignal, id = ++seq): Promise<T> {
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

/** 상한을 넘으면 아무도 안 보는 문서부터 놓고, 그래도 넘으면 가장 오래 쓰지 않은 문서를 놓는다 (Map 차례 = 오래 쓰지 않은 차례).
 *  화면이 다시 뜨면(흔적 지우기 뒤 새로 고침) 연 미리보기의 id 를 잃어 닫기가 오지 않는다: 그 문서들이 엔진이 다시 켜질 때까지 남았다.
 *  보던 화면은 PREVIEW_GONE 을 받아 한 번 다시 연다 */
function trim() {
  for (const [key, h] of held) {
    if (held.size <= MAX_DOCS) break;
    if (h.refs === 0 && h.settled) drop(key);
  }
  for (const [key, h] of held) {
    if (held.size <= MAX_DOCS) break;
    if (h.settled) drop(key);
  }
  makeRoom(0);
}

/** 원본 크기 합(incoming: 곧 짤 문서)이 상한을 넘으면 아무도 안 보는 문서를 오래된 것부터 놓는다.
 *  보고 있는 문서는 놓지 않는다: 두 화면이 큰 문서를 하나씩 보면 서로를 놓고 다시 열기를 되풀이한다 */
function makeRoom(incoming: number) {
  let total = incoming;
  for (const h of held.values()) total += h.bytes;
  for (const [key, h] of held) {
    if (total <= MAX_HELD_BYTES) break;
    if (h.refs === 0 && h.settled) { total -= h.bytes; drop(key); }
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
  // 끊어서 줄에서 빼 달라고 한 열기는 다 짜진 것이 아니면 다시 쓰지 않는다 (빠졌으면 그 답은 실패다)
  if (h?.cancelled && !h.ok) h = undefined;
  if (h) {
    // 다시 쓰는 문서는 가장 최근 것으로 (오래된 차례에서 뒤로)
    held.delete(key);
    held.set(key, h);
  } else {
    // 짜기 전에 자리를 낸다: 다 짠 뒤에 놓으면 작업자가 잠시 옛 문서들과 새 문서를 함께 든다
    makeRoom(bytes.length);
    const fresh: Held = { key, refs: 0, settled: false, meta: Promise.resolve(null as unknown as Meta), bytes: bytes.length };
    fresh.openId = ++seq;
    fresh.meta = ask<Meta>({ op: 'open', key, bytes, ...(p.password ? { password: p.password } : {}) }, undefined, fresh.openId)
      .then((m) => {
        fresh.ok = true;
        // 짜는 사이 표에서 빠졌으면(짜다 끊은 문서를 다시 열었다 줄에 선 채 또 끊음) 작업자에만 남은 조판을 놓는다:
        // 놓으라고 보내는 곳이 없어 4개·64MB 상한 밖에서 작업자에 남았다(66차)
        if (!held.has(key)) {
          job?.next({ op: 'drop', key } satisfies Req);
          if (!held.size && !waits.size && job) forget(new Error('PREVIEW_GONE'));
        }
        return m;
      })
      .finally(() => { fresh.settled = true; });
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
      else {
        // 아직 줄에 서 있으면 작업자가 빼고(PREVIEW_CANCELLED 로 실패), 이미 짜는 중이면 끝나는 대로 이 문서만 놓는다
        h.cancelled = true;
        job?.next({ op: 'cancel', id: h.openId! } satisfies Req);
        h.meta.then(() => { if (held.get(key) === h && h.refs === 0) drop(key); }, () => {});
      }
    }
    throw readable(err);
  }
}

export async function previewPages(p: { id: string; pages: number[] }, signal?: AbortSignal): Promise<{ pages: Array<{ page: number; svg: string }> }> {
  const h = held.get(p.id);
  if (!h) throw new Error('PREVIEW_GONE: 미리보기를 닫았습니다. 문서를 다시 열어 보세요.');
  // 쪽을 달라는 문서는 가장 최근 것으로 (상한을 넘을 때 오래 쓰지 않은 것부터 놓는다)
  held.delete(p.id);
  held.set(p.id, h);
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
/** HWPX 는 풀린 XML 이 이보다 크면 작업자에서 */
const WORKER_XML_BYTES = 2 * 1024 * 1024;
/** kordoc 쪽 크기는 pt, 쪽 SVG 를 PDF 로 찍는 쪽(pagesHtml)은 96dpi px 을 받는다 */
const PX = 96 / 72;

async function* pagesHere(bytes: Uint8Array, password?: string): AsyncGenerator<Page> {
  const doc = await layout(bytes, password);
  for (const sp of doc.scene.pages) yield { svg: doc.pageSvg(sp.page) ?? '', width: sp.width * PX, height: sp.height * PX };
}

registerJob('kordoc-pages', async ({ bytes, password }: { bytes: Uint8Array; password?: string }, port) => {
  for await (const p of pagesHere(bytes, password)) {
    port.send(p);
    await port.next();
  }
});

registerJob('kordoc-page-count', async ({ bytes, password }: { bytes: Uint8Array; password?: string }) => (await layout(bytes, password)).scene.pages.length);

/** kordoc 조판으로 센 쪽 수 (작업자에서: 조판 메모리를 작업자와 함께 놓는다). 문서 정보의 쪽 수가 어림일 때 (doc_info exact_pages) */
export function kordocPageCount(bytes: Uint8Array, password?: string, signal?: AbortSignal): Promise<number> {
  return runJob<number>('kordoc-page-count', { bytes, password }, { signal }).result;
}

/** 초안처럼 작은 문서의 쪽 수를 여러 번 잴 때: 작업자를 띄우지 않고 바로 조판한다(몇 쪽 초안 한 번에 10ms 안팎). 그림이 든 견본처럼 크면 작업자로 */
export async function draftPageCount(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
  if (bytes.length >= WORKER_BYTES || zipXmlBytes(bytes) >= WORKER_XML_BYTES) return kordocPageCount(bytes, undefined, signal);
  return (await layout(bytes)).scene.pages.length;
}

/** 한글 문서 쪽 SVG 를 차례로 (PDF 만들기·나란히 비교). 쪽 크기는 px(96dpi). 큰 문서는 작업자에서, 취소하면 바로 멈춘다 */
export async function* kordocPages(bytes: Uint8Array, password?: string, signal?: AbortSignal): AsyncGenerator<Page> {
  // 압축된 크기만 보면 190KB HWPX(구역 XML 4.1MB)가 주 스레드에서 1초 짜였다 → 풀린 XML 크기도 본다
  // HWP 는 풀린 크기를 미리 못 재서 늘 작업자로 (242KB HWP 가 805쪽, 주 스레드 조판 1.8초)
  const hwp = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  if (!hwp && bytes.length < WORKER_BYTES && zipXmlBytes(bytes) < WORKER_XML_BYTES) {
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

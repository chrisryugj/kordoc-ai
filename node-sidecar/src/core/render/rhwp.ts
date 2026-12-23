/** rhwp(@rhwp/core WASM) — 한글 문서 쪽 SVG. 편집기와 같은 버전(0.8.7), 설치본은 external 스테이징
 *
 * render_preview(FillWizard 미리보기)와 PDF 내보내기가 같이 쓴다.
 * PDF 를 kordoc renderDocument 대신 rhwp 로 그리는 이유: kordoc 렌더는 칸 안 줄바꿈(hp:lineBreak)을 아직 무시해서
 * 줄 배치 정보가 없는 문서(누름틀 채움·생성본)의 여러 줄 본문이 한 덩어리로 붙는다.
 */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ParseSuccess } from 'kordoc';
import { logger } from '../../infra/logger.js';
import { registerJob, runJob } from '../../infra/worker.js';

interface RhwpDoc {
  pageCount(): number;
  renderPageSvg(pageNum: number): string;
  getPageInfo(pageNum: number): string;
  free?(): void;
}

export interface RhwpModule {
  default: (input?: unknown) => Promise<unknown>;
  HwpDocument: { new (data: Uint8Array): RhwpDoc; openWithPassword(data: Uint8Array, password: string): RhwpDoc };
  version?: () => string;
}

let rhwpPromise: Promise<RhwpModule> | null = null;

/** 비-리터럴 경로 dynamic import 는 esbuild 가 번들에 넣지 않고 그대로 둔다 (dist/node_modules 의 @rhwp/core) */
export function loadRhwp(): Promise<RhwpModule> {
  if (rhwpPromise) return rhwpPromise;
  rhwpPromise = (async () => {
    const entry = createRequire(import.meta.url).resolve('@rhwp/core');
    const mod = (await import(pathToFileURL(entry).href)) as RhwpModule;
    await mod.default({ module_or_path: await readFile(join(dirname(entry), 'rhwp_bg.wasm')) });
    logger.info(`[rhwp] WASM 로드${mod.version ? ` (v${mod.version()})` : ''}`);
    return mod;
  })();
  rhwpPromise.catch(() => { rhwpPromise = null; });
  return rhwpPromise;
}

export async function openRhwp(bytes: Uint8Array, password?: string): Promise<RhwpDoc> {
  const rhwp = await loadRhwp();
  try {
    return password ? rhwp.HwpDocument.openWithPassword(bytes, password) : new rhwp.HwpDocument(bytes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/비밀번호|password|암호/i.test(msg)) throw new Error(password ? '암호가 맞지 않습니다. 다시 확인하세요.' : '암호가 걸린 문서입니다. 암호를 넣고 다시 시도하세요.');
    throw err;
  }
}

/** rhwp(0.8.7)로 열어도 되는 쪽 수 상한 — 쪽 수에 따라 여는 시간이 가파르게 늘고(1만 쪽급은 수 분) 그동안 엔진 전체가 멈춘다.
 *  화면 미리보기(src/lib/rhwp-preview.ts RHWP_MAX_PAGES)와 같은 기준 */
export const RHWP_MAX_PAGES = 1000;

/** kordoc 이 쪽을 실제로 센 문서인가: 저장된 줄 배치(layout)나 다시 짠 줄(reflow). 아니면(section) 쪽 수 자리에 구역 수가 온다 */
export const knowsPages = (mode?: string): boolean => mode === 'layout' || mode === 'reflow';

/** 줄 배치 정보도 없고 너무 커서 다시 짜지도 않은 문서는 kordoc 쪽 수가 구역 수로 나온다. 그럴 때만 글 양으로 어림잡는다
 *  (rhwp 실측 614·619·751자/쪽). 1쪽짜리 빽빽한 문서를 잘못 늘리지 않게 6천 자 넘고 3배 넘게 어긋날 때만 */
export function estimatePages(pageCount: number, markdown: string): number | null {
  const est = Math.ceil(markdown.length / 600);
  return est >= 10 && est > pageCount * 3 ? est : null;
}

/** kordoc 으로 쪽 수만 먼저 잰다(1만 쪽 문서도 1초 안). rhwp 로 열기엔 너무 크면 그 쪽 수, 아니면 null */
export async function tooBigForRhwp(bytes: Uint8Array, password?: string): Promise<number | null> {
  // 큰 문서(풀린 XML 30MB~)는 작업자에서 읽는다(`parseBytes`): 여기서 kordoc parse 를 바로 부르면 2만 행 표 문서(XML 66MB)의
  // 쪽 찾기·결재 전 점검·미리보기가 이 한 줄에서 엔진 스레드를 1.3~3.6초 멈췄다. 늦게 불러온다(converter 가 render 를 불러온다)
  const { parseBytes } = await import('../converter/index.js');
  const r = await parseBytes(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { images: false, ocr: false, ...(password ? { password } : {}) }).catch(() => null);
  return r?.success ? tooBigOf(r) : null;
}

/** 이미 읽은 결과(kordoc parse)로 같은 판정을 한다: 방금 읽은 문서를 쪽 수만 보려고 다시 읽지 않게 */
export function tooBigOf(r: ParseSuccess): number | null {
  const n = r.metadata?.pageCount ?? r.pageCount ?? 0;
  // 구역 수만 온 문서는(HWPX·HWP 모두) 글 양으로 어림잡는다 (HWP 는 구역 수 1로 보아 큰 문서도 rhwp 로 열었다)
  const pages = (!knowsPages(r.metadata?.pageMode) && estimatePages(n, r.markdown ?? '')) || n;
  return pages > RHWP_MAX_PAGES ? pages : null;
}

type Page = { svg: string; width: number; height: number };

/** 이보다 큰 문서는 작업자 스레드에서 연다 (infra/worker: 여는 동안 엔진이 멈추고, 끝나도 WASM 메모리를 돌려주지 않는다) */
const WORKER_BYTES = 2 * 1024 * 1024;

registerJob('rhwp-pages', async ({ bytes, password }: { bytes: Uint8Array; password?: string }, port) => {
  for await (const p of pagesHere(bytes, password)) {
    port.send(p);
    await port.next();
  }
});

registerJob('rhwp-convert', async ({ bytes, to }: { bytes: Uint8Array; to: 'hwpx' | 'hwp' }) => convertHere(bytes, to));

/** 쪽을 하나씩 꺼낸다 — 전 쪽 SVG 를 한꺼번에 들고 있지 않게 (사진 많은 문서는 수백 MB). 큰 문서는 작업자에서, 취소하면 바로 멈춘다 */
export async function* rhwpPages(bytes: Uint8Array, password?: string, signal?: AbortSignal): AsyncGenerator<Page> {
  if (bytes.length < WORKER_BYTES) {
    yield* pagesHere(bytes, password);
    return;
  }
  const queue: Page[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  let failure: unknown;
  const ping = () => { const w = wake; wake = undefined; w?.(); };
  const job = runJob<void>('rhwp-pages', { bytes, password }, { signal, onMessage: (p: Page) => { queue.push(p); ping(); } });
  job.result.then(() => { finished = true; ping(); }, (err: unknown) => { failure = err; finished = true; ping(); });
  try {
    for (;;) {
      if (queue.length) {
        yield queue.shift()!;
        job.next();
      } else if (failure) throw failure;
      else if (finished) return;
      else await new Promise<void>((r) => { wake = r; });
    }
  } finally {
    job.stop();
  }
}

/** HWP·HWPX → HWPX·HWP (서식 그대로). 큰 문서는 작업자에서.
 *  HWP 5 → HWPX 는 kordoc 변환이 먼저다: 공공 HWP 67개 실측(2026-11-03, 한/글 2024 저장본이 정답)에서 둘 다 한글에서 다 열렸고,
 *  서식 일치는 kordoc 0.997·rhwp 0.980, rhwp 는 번호 모양(1.→①)·서식 잠금·필드 매개변수를 바꿨다. kordoc 이 못 바꾸면 rhwp 로 */
export async function rhwpConvert(bytes: Uint8Array, to: 'hwpx' | 'hwp', signal?: AbortSignal): Promise<Uint8Array> {
  return bytes.length < WORKER_BYTES ? convertHere(bytes, to) : runJob<Uint8Array>('rhwp-convert', { bytes, to }, { signal }).result;
}

const OLE = [0xd0, 0xcf, 0x11, 0xe0];

async function convertHere(bytes: Uint8Array, to: 'hwpx' | 'hwp'): Promise<Uint8Array> {
  if (to === 'hwpx' && OLE.every((x, i) => bytes[i] === x)) {
    try {
      return await (await import('kordoc')).hwpToHwpx(bytes);
    } catch (err) {
      logger.warn(`[convert] kordoc HWP→HWPX 를 못 해 rhwp 로: ${err instanceof Error ? err.message : err}`);
    }
  }
  const doc = (await openRhwp(bytes)) as unknown as { exportHwpx(): Uint8Array; exportHwp(): Uint8Array; free?(): void };
  try {
    return to === 'hwp' ? doc.exportHwp() : doc.exportHwpx();
  } finally {
    doc.free?.();
  }
}

async function* pagesHere(bytes: Uint8Array, password?: string): AsyncGenerator<Page> {
  const doc = await openRhwp(bytes, password);
  try {
    for (let i = 0; i < doc.pageCount(); i++) {
      // 쪽 사이에 숨을 돌린다 (yield 만으로는 마이크로태스크라 그동안 ping·멈춤 요청을 못 읽었다: 1.1MB 763쪽 HWP 가 39초 멈춤)
      if (i % 8 === 7) await new Promise((r) => setImmediate(r));
      const info = JSON.parse(doc.getPageInfo(i)) as { width: number; height: number };
      yield { svg: doc.renderPageSvg(i), width: info.width, height: info.height };
    }
  } finally {
    doc.free?.();
  }
}

/** 전 쪽 SVG + 쪽 크기(px, 96dpi) */
export async function rhwpPageSvgs(bytes: Uint8Array, password?: string): Promise<Array<{ svg: string; width: number; height: number }>> {
  const doc = await openRhwp(bytes, password);
  try {
    const pages: Array<{ svg: string; width: number; height: number }> = [];
    for (let i = 0; i < doc.pageCount(); i++) {
      const info = JSON.parse(doc.getPageInfo(i)) as { width: number; height: number };
      pages.push({ svg: doc.renderPageSvg(i), width: info.width, height: info.height });
    }
    return pages;
  } finally {
    doc.free?.();
  }
}

/** 59차 M3: PDF 작업의 원본 살피기·쪽 그림은 작업자 잡('pdf-work') 하나에서 하고, 쉬면 작업자를 끝내 PDFium 힙을 놓는다.
 *  엔진 스레드에서 300MB 스캔 PDF 를 열면 RSS 1.4GB(파일의 4.7배)가 문서를 놓은 뒤에도 그대로였다.
 *  작업자 길(runJob)은 같은 스레드에서 등록한 일을 그대로 돌리는 가짜로 바꿔, 무엇을 보내고 언제 끝내는지 본다 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { tempDir } from './tmp-dirs.js';
import { budget } from './cpu-time.js';

type Handler = (data: unknown, port: unknown) => Promise<unknown>;
const w = vi.hoisted(() => {
  const inbox = () => {
    const queue: unknown[] = [];
    let wake: ((v: unknown) => void) | undefined;
    return {
      put(v: unknown) { if (wake) { const f = wake; wake = undefined; f(v); } else queue.push(v); },
      take(): Promise<unknown> { return queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => { wake = r; }); },
    };
  };
  return { inbox, handlers: new Map<string, Handler>(), runs: [] as string[], stops: 0, rendered: 0 };
});
vi.mock('../src/infra/worker.js', () => ({
  registerJob: (kind: string, h: Handler) => { w.handlers.set(kind, h); },
  setWorkerEntry: () => {},
  runJob: (kind: string, data: unknown, opts: { onMessage?: (v: unknown) => void } = {}) => {
    w.runs.push(kind);
    const box = w.inbox();
    const result = w.handlers.get(kind)!(data, { send: (v: unknown) => opts.onMessage?.(v), next: box.take });
    return { result, next: (v?: unknown) => box.put(v ?? 'next'), stop: () => { w.stops++; } };
  },
}));
// 쪽 하나 그리는 데 20ms 걸리는 것처럼 (멈춘 요청이 쪽 사이에서 그만두는지 센다)
vi.mock('../src/core/render/pdfium.js', async (orig) => {
  const m = await orig<typeof import('../src/core/render/pdfium.js')>();
  return {
    ...m,
    rasterPdfPage: async (...a: Parameters<typeof m.rasterPdfPage>) => {
      w.rendered++;
      await new Promise((r) => setTimeout(r, 20));
      return m.rasterPdfPage(...a);
    },
  };
});

const { pdfOpen, pdfThumbs, MAX_WORK_BYTES } = await import('../src/core/pdf-pages/index.js');
const { HOLD_MS, pdfWorkStats } = await import('../src/core/pdf-pages/work.js');

const dir = tempDir('kordoc-r59-pdfw-');
async function pdf(name: string, n: number): Promise<string> {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < n; i++) d.addPage([300, 400]).drawText(`page ${i + 1}`, { x: 20, y: 300, size: 20, font: f });
  const p = join(dir, name);
  writeFileSync(p, await d.save());
  return p;
}

afterEach(() => { vi.useRealTimers(); });

describe('59차 M3: PDF 작업의 PDFium 일은 쉬면 끝나는 작업자에서', () => {
  it('열기와 쪽 그림이 작업자 하나로 가고, 마지막 답 뒤 HOLD_MS 쉬면 작업자를 끝낸다', async () => {
    // pdf-lib 은 읽고 쓰는 사이 setTimeout(0) 으로 쉬어 가므로 가짜 시계도 실제 시간만큼은 흐르게 둔다
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    w.runs.length = 0;
    const stops = w.stops;
    const p = await pdf('a.pdf', 3);
    const src = await pdfOpen({ path: p });
    expect(src.page_count).toBe(3);
    const t = pdfThumbs({ path: src.source, pages: '1-3', width: 100 });
    await vi.advanceTimersByTimeAsync(200);
    expect((await t).pages.map((x) => x.page)).toEqual([1, 2, 3]);
    expect(w.runs).toEqual(['pdf-work']);
    expect(pdfWorkStats().worker).toBe(true);
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1000);
    expect(pdfWorkStats().worker).toBe(true);
    await vi.advanceTimersByTimeAsync(2500);
    expect(pdfWorkStats().worker).toBe(false);
    expect(w.stops).toBe(stops + 1);
  });

  it('멈춘 쪽 그림 요청은 쪽 사이에서 그만둔다 (뒤 요청이 40쪽 그리기 뒤에 줄 서지 않게)', async () => {
    const p = await pdf('b.pdf', 40);
    const src = await pdfOpen({ path: p });
    w.rendered = 0;
    const ac = new AbortController();
    const big = pdfThumbs({ path: src.source, pages: '1-40', width: 80 }, ac.signal).then(() => 'done', (e: Error) => e.name);
    await new Promise((r) => setTimeout(r, 60));
    ac.abort();
    expect(await big).toBe('AbortError');
    const t = Date.now();
    const next = await pdfThumbs({ path: src.source, pages: '1', width: 80 });
    expect(next.pages).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(w.rendered, '그린 쪽 수').toBeLessThan(15);
    expect(Date.now() - t).toBeLessThan(budget(500));
  });

  it(`${MAX_WORK_BYTES / 1048576}MB 넘는 PDF 는 읽지 않고 나눠 넣으라고 거절`, async () => {
    const p = await pdf('huge.pdf', 1);
    // 빈 자리 파일(디스크를 쓰지 않음)로 크기만 늘린다
    truncateSync(p, MAX_WORK_BYTES + 1);
    const msg = await pdfOpen({ path: p }).then(() => '', (e: Error) => e.message);
    expect(msg).toMatch(/MB PDF는 PDF 작업에서 열지 않습니다.*나눠/);
  });
});

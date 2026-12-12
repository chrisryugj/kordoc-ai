/** 64차 리뷰 M5: "쪽마다 그림으로 저장"(pdf_to_images)이 엔진 스레드의 PDFium 으로 그려 150MB PDF 한 쪽에 엔진 RSS 212 → 693MB 가
 *  GC 뒤에도 남았다. 쪽 미리보기(render_pages)·문서 정보(doc_info)·쪽 찾기·보안 PDF 쪽 그림·용량 줄이기의 쪽 그림도 같은 꼴.
 *  PDFium 문서는 작업자 잡('pdf-work') 안에서만 열어야 한다: 작업자 길은 같은 스레드 가짜로 바꾸고, openPdf 를 부른 자리를 본다 */

import { describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { tempDir } from './tmp-dirs.js';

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
  return { inbox, handlers: new Map<string, Handler>(), opened: [] as boolean[] };
});
vi.mock('../src/infra/worker.js', () => ({
  registerJob: (kind: string, h: Handler) => { w.handlers.set(kind, h); },
  setWorkerEntry: () => {},
  runJob: (kind: string, data: unknown, opts: { onMessage?: (v: unknown) => void } = {}) => {
    const box = w.inbox();
    const result = w.handlers.get(kind)!(data, { send: (v: unknown) => opts.onMessage?.(v), next: box.take });
    return { result, next: (v?: unknown) => box.put(v ?? 'next'), stop: () => {} };
  },
}));
// openPdf 를 부른 곳이 작업자 쪽(pdf-pages/work.ts)인지 적는다
vi.mock('../src/core/render/pdfium.js', async (orig) => {
  const m = await orig<typeof import('../src/core/render/pdfium.js')>();
  return {
    ...m,
    openPdf: (...a: Parameters<typeof m.openPdf>) => {
      w.opened.push(/pdf-pages[\\/]work\.ts/.test(new Error().stack ?? ''));
      return m.openPdf(...a);
    },
  };
});

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r64-pdfeng-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { pdfToImages } = await import('../src/core/pdf-pages/index.js');
const { renderPages } = await import('../src/core/render/index.js');
const { docInfo } = await import('../src/core/files/index.js');
const { errorText } = await import('../src/core/errors.js');

const dir = tempDir('kordoc-ai-r64-pdfeng-');
async function pdf(name: string, n: number): Promise<string> {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < n; i++) d.addPage([300, 400]).drawText(`page ${i + 1}`, { x: 20, y: 300, size: 20, font: f });
  const p = join(dir, name);
  writeFileSync(p, await d.save());
  return p;
}

describe('M5: PDFium 은 작업자에서만', () => {
  it('pdf_to_images: 고른 쪽만 그림 파일로, PDFium 은 작업자에서 연다', async () => {
    const p = await pdf('그림.pdf', 3);
    w.opened.length = 0;
    const r = await pdfToImages({ path: p, pages: '2-3', dpi: 72, output_dir: join(dir, 'out') });
    expect(r.files.map((f) => f.split(/[\\/]/).pop())).toEqual(['그림_02.png', '그림_03.png']);
    expect(r.files.every((f) => existsSync(f))).toBe(true);
    expect(w.opened.length).toBeGreaterThan(0);
    expect(w.opened.every(Boolean)).toBe(true);
  });

  it('render_pages·doc_info 의 PDF 도 작업자에서 연다', async () => {
    const p = await pdf('미리.pdf', 2);
    w.opened.length = 0;
    const r = await renderPages({ path: p, pages: '1-2', max_width: 300 });
    expect(r.page_count).toBe(2);
    expect(r.pages.map((x) => x.page)).toEqual([1, 2]);
    const info = await docInfo(p);
    expect(info.page_count).toBe(2);
    expect(w.opened.length).toBeGreaterThan(0);
    expect(w.opened.every(Boolean)).toBe(true);
  });

  it('작업자 상한(500MB)을 넘는 PDF 는 읽기 전에 한국어로 거절하고 폴더를 만들지 않는다', async () => {
    const big = join(dir, '큰.pdf');
    writeFileSync(big, '');
    truncateSync(big, 501 * 1024 * 1024);
    const out = join(dir, 'big-out');
    const msg = await pdfToImages({ path: big, output_dir: out }).then(() => 'OK', (e: unknown) => errorText(e));
    expect(msg).toMatch(/501MB PDF는.*500MB까지/);
    expect(existsSync(out) ? readdirSync(out) : []).toEqual([]);
  });
});

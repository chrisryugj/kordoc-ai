/** 65차: 나란히 비교만 엔진 스레드에서 PDF 를 열어, 원본을 품은 PDFium 힙이 앱을 끌 때까지 남았고(157MB PDF 두 개에 V8·WASM 237MB, 작업자로는 쉰 뒤 72MB) 크기 상한도 없었다.
 *  글자 상자도 작업자 잡('pdf-work')에서 읽고, 다른 PDF 길과 같은 크기 상한을 본다 (가짜 작업자는 review64-pdf-engine-thread 와 같은 꼴) */

import { describe, expect, it, vi } from 'vitest';
import { truncateSync, writeFileSync } from 'node:fs';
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

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r65-cmp-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { compareVisual, layoutOf } = await import('../src/core/comparator/visual.js');

const dir = tempDir('kordoc-ai-r65-cmp-');
async function pdf(name: string, lines: string[]): Promise<string> {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (const t of lines) d.addPage([300, 400]).drawText(t, { x: 20, y: 300, size: 20, font: f });
  const p = join(dir, name);
  writeFileSync(p, await d.save());
  return p;
}

describe('나란히 비교의 PDF 글자 자리', () => {
  it('PDFium 은 작업자에서만 열고, 글자 자리는 쪽 좌표 그대로', async () => {
    // 쪽 글이 아주 짧으면 글자층이 없는 스캔으로 보여, OCR 모델이 없는 PC(CI)에서는 비교가 멈춘다
    const a = await pdf('옛.pdf', ['Budget 1200 for 2026', 'Second page of the plan']);
    const b = await pdf('새.pdf', ['Budget 3400 for 2026', 'Second page of the plan']);
    w.opened.length = 0;
    const v = await compareVisual({ old_path: a, new_path: b });
    expect(w.opened.length).toBeGreaterThan(0);
    expect(w.opened.every(Boolean)).toBe(true);
    expect(v.old!.pages).toEqual([{ width: 300, height: 400 }, { width: 300, height: 400 }]);
    expect(v.new!.marks).toHaveLength(1);
    const layout = await layoutOf(b);
    if (typeof layout === 'string') throw new Error(layout);
    expect(layout.glyphs.map((g) => g.c).join('')).toBe('Budget3400for2026Secondpageoftheplan');
    const first = layout.glyphs[0];
    expect(first.p).toBe(0);
    expect(first.x).toBeGreaterThan(18);
    expect(first.x).toBeLessThan(24);
    expect(first.y).toBeGreaterThan(80);
    expect(first.y).toBeLessThan(100);
  });

  it('상한(500MB)을 넘는 PDF 는 열지 않고 대조표로 안내한다', async () => {
    const big = join(dir, '큰.pdf');
    writeFileSync(big, '%PDF-1.7\n');
    truncateSync(big, 501 * 1024 * 1024);
    w.opened.length = 0;
    expect(await layoutOf(big)).toMatch(/501MB PDF라.*500MB까지.*대조표/);
    expect(w.opened).toEqual([]);
  });

  it('멈추면 오류로 끝난다 (못 그렸다는 안내로 바꾸지 않는다)', async () => {
    const a = await pdf('멈춤.pdf', ['one']);
    const ac = new AbortController();
    ac.abort();
    await expect(layoutOf(a, ac.signal)).rejects.toThrow();
  });
});

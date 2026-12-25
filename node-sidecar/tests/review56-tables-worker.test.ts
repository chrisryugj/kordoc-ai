/** 56차 리뷰 M2: 표 뽑기(tables_extract)의 한글·엑셀·워드 길이 kordoc extractTables 를 엔진 주 스레드에서 문서 통째로 돌렸다.
 *  40,000행 엑셀 하나에 주 스레드가 72초 멈췄고(엔진 멈춤 감시는 120초면 엔진을 다시 켠다) 멈추기도 끝까지 돈 뒤에야 먹었다.
 *  PDF 길처럼 작업자 잡('tables')으로 돌리고 멈추면 작업자를 끝낸다. 작업자 길(runJob)은 가짜로 바꿔 무엇을 넘겼는지 본다 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { join } from 'node:path';
import { muteNotifications } from '../src/infra/progress.js';
import { sample } from './doc-helpers.js';
import { tempDir } from './tmp-dirs.js';
import { budget } from './cpu-time.js';

type Handler = (data: unknown, port: unknown) => Promise<unknown>;
const w = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  /** 'hang': 끝나지 않는 작업자(멈추면 그때 거절) · 'real': 등록한 일을 그대로 */
  mode: 'hang' as 'hang' | 'real',
  calls: [] as Array<{ kind: string; data: unknown; signal?: AbortSignal }>,
}));
vi.mock('../src/infra/worker.js', () => ({
  registerJob: (kind: string, h: Handler) => { w.handlers.set(kind, h); },
  setWorkerEntry: () => {},
  runJob: (kind: string, data: unknown, opts: { signal?: AbortSignal } = {}) => {
    w.calls.push({ kind, data, signal: opts.signal });
    const result = w.mode === 'real'
      ? w.handlers.get(kind)!(data, { send() {}, next: async () => undefined })
      : new Promise((_, reject) => {
        const stop = () => reject(opts.signal!.reason ?? new DOMException('작업을 취소했습니다', 'AbortError'));
        if (opts.signal?.aborted) stop(); else opts.signal?.addEventListener('abort', stop, { once: true });
      });
    return { result, next() {}, stop() {} };
  },
}));

const { tablesExtract } = await import('../src/core/excel/index.js');
const out = tempDir('kordoc-r56-tables-');
process.env.KORDOC_AI_DATA_DIR = join(out, 'appdata');
muteNotifications();
const HWPX = sample('4-보고서_디지털 행정 혁신 추진계획.hwpx');

beforeEach(() => { w.calls.length = 0; });

describe('표 뽑기(한글·엑셀)는 작업자에서, 멈추면 바로 끝난다', () => {
  it('작업자 잡 tables 로 보내고 멈춤 신호를 같이 넘긴다. 멈추면 곧 AbortError', async () => {
    w.mode = 'hang';
    const ac = new AbortController();
    const p = tablesExtract({ path: HWPX, format: 'md', output_path: join(out, '표.md') }, ac.signal);
    await new Promise((r) => setTimeout(r, 30));
    expect(w.calls.map((c) => c.kind)).toEqual(['tables']);
    expect(w.calls[0].signal).toBe(ac.signal);
    const t = Date.now();
    ac.abort();
    await expect(p).rejects.toThrow(/abort|취소/i);
    expect(Date.now() - t).toBeLessThan(budget(500));
  });

  it('작업자 일(tables)은 문서 바이트만 받아 쪽·분류가 든 표를 돌려준다 (결과는 주 스레드에서 저장)', async () => {
    w.mode = 'real';
    const r = await tablesExtract({ path: HWPX, format: 'md', output_path: join(out, '표2.md') });
    expect(w.calls[0].kind).toBe('tables');
    expect(w.calls[0].data).toEqual({ buf: expect.any(Uint8Array) });
    expect(r.tables.length).toBeGreaterThan(0);
    expect(r.tables.every((t) => t.page && t.page >= 1)).toBe(true);
    expect(r.output_path).toBe(join(out, '표2.md'));
  });
});

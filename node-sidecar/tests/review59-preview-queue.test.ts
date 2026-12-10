/** 59차 M4: 쪽 미리보기 작업자는 요청을 차례로 한다. 다른 문서를 보는 동안 열자마자 끊은(넘겨 본) 문서들의 조판이 줄에 남아,
 *  마지막에 연 문서가 그 뒤에 섰다(끊은 문서 4개면 혼자 열 때의 약 5배). 끊은 열기는 아직 줄에 서 있으면 작업자가 뺀다.
 *  조판은 한 번에 200ms 걸리는 가짜로 바꿔 차례만 본다 */

import { describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';

const k = vi.hoisted(() => ({ calls: 0, ms: 200 }));
vi.mock('kordoc', async (orig) => ({
  ...(await orig<typeof import('kordoc')>()),
  layoutDocument: async () => {
    k.calls++;
    await new Promise((r) => setTimeout(r, k.ms));
    return { scene: { pages: [{ page: 1, width: 595, height: 842 }] }, pageSvg: () => '<svg/>' };
  },
}));

const { previewClose, previewOpen, previewPages } = await import('../src/core/render/kordoc-preview.js');
const doc = () => randomBytes(64).toString('base64');

describe('59차: 끊은 미리보기 열기가 작업자 줄을 차지하지 않는다', () => {
  it('보던 문서는 그대로, 끊은 4개 뒤에 연 문서가 혼자 열 때의 2.5배 안에 열린다', async () => {
    const a = await previewOpen({ data_b64: doc() });
    let t = Date.now();
    const solo = await previewOpen({ data_b64: doc() });
    const soloMs = Date.now() - t;
    previewClose({ id: solo.id });
    k.calls = 0;
    for (let i = 0; i < 4; i++) {
      const ac = new AbortController();
      const p = previewOpen({ data_b64: doc() }, ac.signal).catch((e: Error) => e.name);
      await new Promise((r) => setTimeout(r, 30));
      ac.abort();
      expect(await p).toBe('AbortError');
    }
    t = Date.now();
    await previewOpen({ data_b64: doc() });
    const lastMs = Date.now() - t;
    expect(lastMs / soloMs, `혼자 ${soloMs}ms, 끊은 4개 뒤 ${lastMs}ms`).toBeLessThan(2.5 * (process.env.CI ? 1.5 : 1));
    // 짜기 시작한 첫 번째 끊은 문서만 짜고 나머지 셋은 줄에서 빠졌다 (+ 마지막 문서)
    expect(k.calls).toBeLessThanOrEqual(2);
    expect((await previewPages({ id: a.id, pages: [1] })).pages).toHaveLength(1);
  });

  it('끊은 문서를 곧바로 다시 열면 새로 짜서 연다', async () => {
    const a = await previewOpen({ data_b64: doc() });
    const b = doc();
    const first = new AbortController();
    const busy = previewOpen({ data_b64: doc() }, first.signal).catch(() => null);
    const ac = new AbortController();
    const p = previewOpen({ data_b64: b }, ac.signal).catch((e: Error) => e.name);
    await new Promise((r) => setTimeout(r, 30));
    ac.abort();
    first.abort();
    expect(await p).toBe('AbortError');
    await busy;
    const again = await previewOpen({ data_b64: b });
    expect(again.page_count).toBe(1);
    previewClose({ id: again.id });
    previewClose({ id: a.id });
  });
});

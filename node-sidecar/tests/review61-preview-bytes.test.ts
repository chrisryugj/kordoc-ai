/** 61차 M: 쪽 미리보기 작업자가 문서 수(4개)로만 상한을 두었다. 그림 많은 큰 문서 넷을 넘겨 보면(앞 문서는 닫혀 60초 머무름)
 *  작업자가 넷의 조판을 함께 들어 2.6GB. 원본 크기 합 상한을 넘으면 아무도 안 보는 문서를 오래된 것부터, 새 문서를 짜기 전에 놓는다.
 *  조판은 가짜로 바꿔(짤 때 들고 있던 문서 수를 적음) 차례만 본다. 문서는 24MB 셋이면 상한(64MB)을 넘는다 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from './tmp-dirs.js';

const k = vi.hoisted(() => ({ heldAtLayout: [] as number[], stats: null as null | (() => { docs: number }) }));
vi.mock('kordoc', async (orig) => ({
  ...(await orig<typeof import('kordoc')>()),
  layoutDocument: async () => {
    // 이 문서를 짜기 시작할 때 이미 들고 있던 문서 수 (새 문서는 아직 안 셈: 짜는 동안 함께 드는 것)
    k.heldAtLayout.push((k.stats?.().docs ?? 1) - 1);
    return { scene: { pages: [{ page: 1, width: 595, height: 842 }] }, pageSvg: () => '<svg/>' };
  },
}));

const { previewClose, previewOpen, previewPages, previewStats } = await import('../src/core/render/kordoc-preview.js');
k.stats = previewStats;

const MB = 1024 * 1024;
const dir = tempDir('kordoc-r61-preview-');
mkdirSync(dir, { recursive: true });
let n = 0;
/** 24MB 문서 (내용이 달라 열쇠가 다르다) */
function big(): string {
  const p = join(dir, `큰문서${++n}.hwpx`);
  writeFileSync(p, Buffer.alloc(24 * MB, n));
  return p;
}

describe('61차: 미리보기 작업자는 원본 크기 합으로도 상한', () => {
  it('넘겨 본(닫은) 큰 문서는 새 문서를 짜기 전에 오래된 것부터 놓는다', async () => {
    const a = await previewOpen({ path: big() });
    previewClose({ id: a.id });
    const b = await previewOpen({ path: big() });
    previewClose({ id: b.id });
    k.heldAtLayout.length = 0;
    const c = await previewOpen({ path: big() });
    // A+B+C = 72MB > 64MB: C 를 짜기 전에 A 를 놓았다 (옛 판은 셋을 함께 들고 짰다)
    expect(k.heldAtLayout).toEqual([1]);
    expect(previewStats().docs).toBe(2);
    await expect(previewPages({ id: a.id, pages: [1] })).rejects.toThrow(/^PREVIEW_GONE/);
    expect((await previewPages({ id: b.id, pages: [1] })).pages).toHaveLength(1);
    expect((await previewPages({ id: c.id, pages: [1] })).pages).toHaveLength(1);
    previewClose({ id: c.id });
  });

  it('보고 있는 문서는 크기 합을 넘어도 놓지 않는다 (두 화면이 서로를 놓고 다시 열지 않게)', async () => {
    const views = [await previewOpen({ path: big() }), await previewOpen({ path: big() }), await previewOpen({ path: big() })];
    for (const v of views) expect((await previewPages({ id: v.id, pages: [1] })).pages).toHaveLength(1);
    for (const v of views) previewClose({ id: v.id });
  });

  it('작은 문서 넷은 그대로 든다 (문서 수 상한만)', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const p = join(dir, `작은문서${i}.hwpx`);
      writeFileSync(p, Buffer.alloc(64 * 1024, 200 + i));
      const o = await previewOpen({ path: p });
      previewClose({ id: o.id });
      ids.push(o.id);
    }
    for (const id of ids) expect((await previewPages({ id, pages: [1] })).pages).toHaveLength(1);
  });
});

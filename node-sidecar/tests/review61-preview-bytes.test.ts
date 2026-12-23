/** 61차 M: 쪽 미리보기 작업자가 문서 수(4개)로만 상한을 두었다. 그림 많은 큰 문서 넷을 넘겨 보면(앞 문서는 닫혀 60초 머무름)
 *  작업자가 넷의 조판을 함께 들어 2.6GB. 원본 크기 합 상한을 넘으면 아무도 안 보는 문서를 오래된 것부터, 새 문서를 짜기 전에 놓는다.
 *  조판은 가짜로 바꿔(짤 때 들고 있던 문서 수를 적음) 차례만 본다. 문서는 24MB 셋이면 상한(64MB)을 넘는다.
 *  큰 문서는 디스크에 쓰지 않고 바이트(data_b64)로 연다: 상한은 바이트 수만 본다. 24MB 파일 셋을 쓰고 다시 읽던 때
 *  Windows CI 러너에서 시험 하나가 보통 0.4~1.1초, 느린 날 7.7초·10초 넘김(시간 초과)이었다(51375805927. 이 맥북 0.04~0.18초) */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

// 진짜 kordoc 을 불러오는 시간을 시험 시간 밖으로: 안 그러면 처음 짜는 시험(첫 시험)이 그 시간을 문다(Windows CI 에서 둘째 시험의 두 배)
await import('kordoc');
const { previewClose, previewOpen, previewPages, previewStats } = await import('../src/core/render/kordoc-preview.js');
k.stats = previewStats;

const MB = 1024 * 1024;
const dir = tempDir('kordoc-r61-preview-');
mkdirSync(dir, { recursive: true });
let n = 0;
/** 24MB 문서 (내용이 달라 열쇠가 다르다) */
function big(): { data_b64: string } {
  return { data_b64: Buffer.alloc(24 * MB, ++n).toString('base64') };
}

/** 시험이 보고 있는(아직 닫지 않은) 미리보기. 시험이 도중에 실패하거나 시간이 다 돼도 다음 시험 전에 닫는다:
 *  보고 있는 큰 문서 셋(72MB)이 남으면 다음 시험이 연 문서는 닫는 대로 놓여(상한을 넘으면 안 보는 문서부터 놓는다)
 *  앞 시험의 시간 초과가 뒤 시험의 PREVIEW_GONE 으로 번졌다 */
const viewing: string[] = [];
/** signal: 시험 시간이 다 되면 꺼진다. 끝난 시험의 남은 줄이 뒤 시험 도중에 문서를 더 열지 않게 */
async function open(doc: { path: string } | { data_b64: string }, signal: AbortSignal) {
  const o = await previewOpen(doc, signal);
  viewing.push(o.id);
  return o;
}
function close(id: string): void {
  const at = viewing.indexOf(id);
  if (at < 0) return;
  viewing.splice(at, 1);
  previewClose({ id });
}
afterEach(() => { for (const id of viewing.splice(0)) previewClose({ id }); });
/** 24MB 를 여러 번 옮기는 시험의 시간 여유 (기본 10초) */
const ROOMY = 60_000;

describe('61차: 미리보기 작업자는 원본 크기 합으로도 상한', () => {
  it('넘겨 본(닫은) 큰 문서는 새 문서를 짜기 전에 오래된 것부터 놓는다', async ({ signal }) => {
    const a = await open(big(), signal);
    close(a.id);
    const b = await open(big(), signal);
    close(b.id);
    k.heldAtLayout.length = 0;
    const c = await open(big(), signal);
    // A+B+C = 72MB > 64MB: C 를 짜기 전에 A 를 놓았다 (옛 판은 셋을 함께 들고 짰다)
    expect(k.heldAtLayout).toEqual([1]);
    expect(previewStats().docs).toBe(2);
    await expect(previewPages({ id: a.id, pages: [1] })).rejects.toThrow(/^PREVIEW_GONE/);
    expect((await previewPages({ id: b.id, pages: [1] })).pages).toHaveLength(1);
    expect((await previewPages({ id: c.id, pages: [1] })).pages).toHaveLength(1);
    close(c.id);
  }, ROOMY);

  it('보고 있는 문서는 크기 합을 넘어도 놓지 않는다 (두 화면이 서로를 놓고 다시 열지 않게)', async ({ signal }) => {
    const views = [await open(big(), signal), await open(big(), signal), await open(big(), signal)];
    for (const v of views) expect((await previewPages({ id: v.id, pages: [1] })).pages).toHaveLength(1);
    for (const v of views) close(v.id);
  }, ROOMY);

  it('작은 문서 넷은 그대로 든다 (문서 수 상한만)', async ({ signal }) => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const p = join(dir, `작은문서${i}.hwpx`);
      writeFileSync(p, Buffer.alloc(64 * 1024, 200 + i));
      const o = await open({ path: p }, signal);
      close(o.id);
      ids.push(o.id);
    }
    for (const id of ids) expect((await previewPages({ id, pages: [1] })).pages).toHaveLength(1);
  });
});

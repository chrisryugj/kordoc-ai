/** 58차 리뷰: 쪽 맞춤 다듬기 (못 당길 덩어리 뒤의 넘친 줄) */

import { describe, it, expect, vi } from 'vitest';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';

const layouts: number[] = [];
vi.mock('kordoc', async (orig) => {
  const real = await orig<typeof import('kordoc')>();
  return { ...real, renderDocumentToScene: async (...a: Parameters<typeof real.renderDocumentToScene>) => { layouts.push(1); return real.renderDocumentToScene(...a); } };
});
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { fitBytes } from '../src/core/page-fit/index.js';

const LINE = '가온시는 문서 업무 시간을 줄이려고 표준 서식과 자동 취합을 함께 도입하며 담당자 교육을 병행한다.';

/** 덩어리마다 줄 수(lens), 덩어리 사이는 쪽 나누기 */
async function blocks(lens: number[]): Promise<Uint8Array> {
  const md = lens.flatMap((n) => Array.from({ length: n }, (_, i) => `${i + 1}) ${LINE}`)).join('\n\n');
  const zip = await JSZip.loadAsync(await markdownToHwpx(md));
  let sec = await zip.file('Contents/section0.xml')!.async('string');
  let k = 0;
  sec = sec.replace(/<hp:p\b([^>]*)>(?=<hp:run[^>]*><hp:t>1\))/g, (m, a) => (k++ === 0 ? m : `<hp:p${a.replace(/\spageBreak="0"/, '')} pageBreak="1">`));
  zip.file('Contents/section0.xml', sec);
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
}

describe('못 당길 덩어리 뒤의 넘친 줄', () => {
  it('못 당길 덩어리 25개(47줄) 뒤 당길 수 있는 덩어리 3개(44줄): 뒤 셋을 당긴다', async () => {
    const r = await fitBytes(await blocks([...Array(25).fill(47), 44, 44, 44]));
    expect(r.result.changes.filter((c) => c.kind === 'spill').length).toBe(3);
    expect(r.bytes).toBeDefined();
  }, 300_000);
  it('못 당길 덩어리는 한 번에 재 본다: 덩어리 수만큼 조판하지 않는다', async () => {
    const b = await blocks(Array(30).fill(47));
    layouts.length = 0;
    const r = await fitBytes(b);
    expect(r.result.changes).toEqual([]);
    // 시작 두 번 + 한꺼번에 한 번 (+ 제목 뒤 다시 보기 한 번)
    expect(layouts.length).toBeLessThanOrEqual(5);
    expect(r.result.notes.join(' ')).not.toMatch(/이번에 보지 않았습니다/);
    expect(r.result.notes[0]).toMatch(/줄이면 쪽이 줄어듭니다/);
  }, 300_000);
});

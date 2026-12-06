/** 미리보기 세션: layoutDocument 가 없는 kordoc(4.25.42까지)은 고른 쪽만 그리는 조판을 다시 하고, 그린 쪽은 상한까지만 들고 있는다.
 *  실패한 열기만 있으면 작업자를 끝낸다 (이 파일은 모듈 상태가 새로 시작해 들고 있는 문서가 없다) */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls: Array<number[] | string | undefined> = [];
vi.mock('kordoc', async (orig) => {
  const real = await orig<typeof import('kordoc')>();
  return {
    ...real,
    layoutDocument: undefined,
    renderDocumentToScene: async (input: Parameters<typeof real.renderDocumentToScene>[0], o: Parameters<typeof real.renderDocumentToScene>[1]) => {
      calls.push(o?.pages);
      return real.renderDocumentToScene(input, o);
    },
  };
});

import { markdownToHwpx } from 'kordoc';
import { kordocPages, previewClose, previewOpen, previewPages, previewStats } from '../src/core/render/kordoc-preview.js';

const longDoc = async (n: number) => {
  const md = Array.from({ length: n }, (_, i) => `${i + 1}. 가온시 문서 업무 개선 과제를 차례로 적어 쪽을 여러 장 채운다.`).join('\n\n');
  return Buffer.from(await markdownToHwpx(md));
};

describe('layoutDocument 없는 kordoc', () => {
  beforeEach(() => { calls.length = 0; });

  it('깨진 문서 열기만 있었다면 실패 뒤 작업자를 끝낸다', async () => {
    expect(previewStats()).toEqual({ docs: 0, worker: false });
    await expect(previewOpen({ data_b64: Buffer.from('PK\u0003\u0004 잘린 파일').toString('base64') })).rejects.toThrow(/^NO_LAYOUT/);
    expect(previewStats()).toEqual({ docs: 0, worker: false });
  });

  it('열 때 앞 몇 쪽만 그리고, 다른 쪽은 그 쪽과 뒤 몇 쪽만 다시 그린다 (전 쪽을 한 번에 그리지 않음)', async () => {
    const meta = await previewOpen({ data_b64: (await longDoc(700)).toString('base64') });
    expect(meta.page_count).toBeGreaterThan(16);
    expect(calls).toEqual([[1, 2, 3, 4, 5, 6, 7, 8]]);
    expect((await previewPages({ id: meta.id, pages: [3] })).pages[0].svg).toContain('data-page="3"');
    expect(calls).toHaveLength(1);
    expect((await previewPages({ id: meta.id, pages: [10] })).pages[0].svg).toContain('data-page="10"');
    expect(calls[1]).toEqual([10, 11, 12, 13, 14, 15, 16, 17]);
    await previewPages({ id: meta.id, pages: [14] });
    expect(calls).toHaveLength(2);
    expect(calls.every((p) => Array.isArray(p) && p.length <= 8)).toBe(true);
    previewClose({ id: meta.id });
  });

  it('쪽 흘리기(PDF·쪽 찾기)는 쪽 묶음씩 그리고 모든 쪽을 차례로 낸다', async () => {
    const pages: number[] = [];
    for await (const p of kordocPages(new Uint8Array(await longDoc(700)))) pages.push(Number(/data-page="(\d+)"/.exec(p.svg)?.[1]));
    expect(pages).toEqual(Array.from({ length: pages.length }, (_, i) => i + 1));
    expect(calls.every((p) => Array.isArray(p) && p.length <= 100)).toBe(true);
  });
});

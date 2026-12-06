/** 미리보기 세션: 실패한 열기만 있으면 작업자를 끝낸다, 쪽 흘리기는 모든 쪽을 차례로 낸다
 *  (이 파일은 모듈 상태가 새로 시작해 들고 있는 문서가 없다) */

import { describe, it, expect } from 'vitest';
import { markdownToHwpx } from 'kordoc';
import { kordocPages, previewOpen, previewStats } from '../src/core/render/kordoc-preview.js';

describe('미리보기 세션', () => {
  it('깨진 문서 열기만 있었다면 실패 뒤 작업자를 끝낸다', async () => {
    expect(previewStats()).toEqual({ docs: 0, worker: false });
    await expect(previewOpen({ data_b64: Buffer.from('PK\u0003\u0004 잘린 파일').toString('base64') })).rejects.toThrow(/^NO_LAYOUT/);
    expect(previewStats()).toEqual({ docs: 0, worker: false });
  });

  it('쪽 흘리기(PDF·쪽 찾기)는 모든 쪽을 차례로 낸다', async () => {
    const md = Array.from({ length: 300 }, (_, i) => `${i + 1}. 가온시 문서 업무 개선 과제를 차례로 적어 쪽을 여러 장 채운다.`).join('\n\n');
    const pages: number[] = [];
    for await (const p of kordocPages(new Uint8Array(Buffer.from(await markdownToHwpx(md))))) pages.push(Number(/data-page="(\d+)"/.exec(p.svg)?.[1]));
    expect(pages.length).toBeGreaterThan(3);
    expect(pages).toEqual(Array.from({ length: pages.length }, (_, i) => i + 1));
  });
});

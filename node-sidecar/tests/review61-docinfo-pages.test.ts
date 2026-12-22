/** 61차 L: 문서 정보의 HWP 쪽 수. 줄 배치 정보가 없는 HWP(앱이 만든 문서·다른 프로그램 저장본)는 kordoc 이 구역 수를 주는데,
 *  어림 표시는 HWPX 만 달아 HWP 는 400문단 문서도 "1쪽"이었다. 편집기 열기 전 1,000쪽 묻기도 그 값을 보았다.
 *  kordoc 4.26.4 부터 그런 문서도 줄을 다시 짜서 쪽을 센다(그 값을 버리고 글 양으로 잡으면 10쪽이 40쪽이 된다). 아주 큰 문서만
 *  구역 수로 남아 어림(page_estimated)이고, exact_pages 로 부르면 kordoc 조판으로 다시 센다 */

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import { hwpxToHwp, markdownToHwpx } from 'kordoc';
import { call, sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});

/** 줄 배치 정보 없는 HWP (kordoc 이 만든 HWPX 를 HWP 로) */
async function plainHwp(path: string, paragraphs: number) {
  const md = Array.from({ length: paragraphs }, (_, i) => `${i + 1}. 가온시 문서 업무 개선 과제를 차례로 적어 쪽을 여러 장 채운다. 같은 글을 길게 이어 쓴다.`).join('\n\n');
  writeFileSync(path, Buffer.from(await hwpxToHwp(Buffer.from(await markdownToHwpx(md)))));
}

describe('61차 doc_info 쪽 수 어림', () => {
  it('다시 짜기 상한(문단 50,000개)을 넘은 HWPX 는 글 양으로 어림잡고 page_estimated·안내를 단다 (구역 수 1 을 쪽 수로 내지 않는다)', async () => {
    const env = setupEnv();
    const path = join(env.work, '아주 큰 문서.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx(Array.from({ length: 50_001 }, () => '가').join('\n\n'))));
    const r = await call('doc_info', { path });
    expect(r.page_count).toBeGreaterThan(1);
    expect(r.page_estimated).toBe(true);
    expect(r.warnings.join(' ')).toContain('어림잡은 값');
  }, 60_000);

  it('줄 배치 정보 없는 긴 HWP 는 kordoc 조판으로 센 쪽 수 (미리보기·쪽 맞춤과 같은 조판, 글 양으로 잡으면 40쪽)', async () => {
    const env = setupEnv();
    const path = join(env.work, '앱이 만든 긴 문서.hwp');
    await plainHwp(path, 400);
    const { layoutDocument } = await import('kordoc');
    const laid = (await layoutDocument(readFileSync(path))).scene.pages.length;
    for (const exact_pages of [false, true]) {
      const r = await call('doc_info', { path, exact_pages });
      expect(r.format).toBe('hwp');
      expect(r.page_count).toBe(laid);
      expect(r.page_estimated).toBeUndefined();
      expect(r.warnings.join(' ')).not.toContain('어림');
    }
  });

  it('앱이 만든 짧은 HWPX 도 실제 쪽 수를 어림 표시 없이 준다', async () => {
    setupEnv();
    const path = sample('4-보고서_디지털 행정 혁신 추진계획.hwpx');
    const r = await call('doc_info', { path });
    expect(r.page_count).toBe(4);
    expect(r.page_estimated).toBeUndefined();
    expect(r.warnings.join(' ')).not.toContain('어림');
    expect((await call('doc_info', { path, exact_pages: true })).page_count).toBe(4);
  });

  it('줄 배치 정보가 있는 HWP 는 어림이 아니다', async () => {
    const env = setupEnv();
    const doc = HwpDocument.createEmpty();
    doc.createBlankDocument();
    doc.insertText(0, 0, 0, '가온시 '.repeat(3000));
    const path = join(env.work, '편집기 저장본.hwp');
    writeFileSync(path, doc.exportHwp());
    doc.free();
    const r = await call('doc_info', { path, exact_pages: true });
    expect(r.format).toBe('hwp');
    expect(r.page_estimated).toBeUndefined();
    expect(r.page_count).toBeGreaterThanOrEqual(1);
  });
});

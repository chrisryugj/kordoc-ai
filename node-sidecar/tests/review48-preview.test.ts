/** 48차 리뷰: 쪽 미리보기 (쪽 범위 "N-"·HWP 쪽 흘리기 작업자·닫지 않은 미리보기 상한) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hwpxToHwp, markdownToHwpx } from 'kordoc';
import { r47Env } from './review47-env.js';

const kinds: string[] = [];
vi.mock('../src/infra/worker.js', async (orig) => {
  const real = await orig<typeof import('../src/infra/worker.js')>();
  return { ...real, runJob: (kind: string, ...rest: unknown[]) => { kinds.push(kind); return (real.runJob as (...a: unknown[]) => unknown)(kind, ...rest); } };
});

import { renderPages } from '../src/core/render/index.js';
import { kordocPages, previewClose, previewOpen, previewStats } from '../src/core/render/kordoc-preview.js';

let env: ReturnType<typeof r47Env>;
beforeAll(() => { env = r47Env('preview48'); });

const LINE = '가온시는 문서 업무 시간을 줄이려고 표준 서식과 자동 취합을 함께 도입하며 담당자 교육을 병행한다.';
const longMd = (n: number, tag = '가온시') => Array.from({ length: n }, (_, i) => `${i + 1}) ${tag} ${LINE}`).join('\n\n');

describe('render_pages 쪽 범위', () => {
  it('한글 문서 "2-" 는 2쪽부터 끝 쪽까지 (PDF 와 같게)', async () => {
    const path = join(env.work, '여러쪽.hwpx');
    writeFileSync(path, new Uint8Array(await markdownToHwpx(longMd(90))));
    const meta = await previewOpen({ path });
    previewClose({ id: meta.id });
    expect(meta.page_count).toBeGreaterThanOrEqual(4);
    const r = await renderPages({ path, pages: '2-', max_width: 200 });
    expect(r.pages.map((p) => p.page)).toEqual(Array.from({ length: Math.min(20, meta.page_count - 1) }, (_, i) => i + 2));
  }, 120_000);
});

describe('쪽 흘리기 작업자', () => {
  it('HWP 는 작아도 작업자로 (풀린 크기를 미리 못 재서, 242KB HWP 가 805쪽)', async () => {
    const h = new Uint8Array(await hwpxToHwp(new Uint8Array(await markdownToHwpx(longMd(5)))));
    kinds.length = 0;
    for await (const _ of kordocPages(h)) break;
    expect(kinds).toContain('kordoc-pages');
  });
});

describe('닫지 않은 미리보기', () => {
  it('화면이 id 를 잃어 닫기가 오지 않아도 들고 있는 문서는 상한(4)을 넘지 않는다', async () => {
    for (let i = 0; i < 5; i++) await previewOpen({ data_b64: Buffer.from(await markdownToHwpx(longMd(20, `문서${i}`))).toString('base64') });
    expect(previewStats().docs).toBeLessThanOrEqual(4);
  }, 120_000);
});

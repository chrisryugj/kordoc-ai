/** 한글 문서 쪽 미리보기(kordoc 조판): 한 번 짜 두고 쪽 SVG 꺼내기, 같은 문서는 다시 짜지 않음, 못 그리는 문서는 NO_LAYOUT */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hwpToHwpx, hwpxToHwp, markdownToHwpx, renderDocumentToScene } from 'kordoc';
import { previewClose, previewOpen, previewPages } from '../src/core/render/kordoc-preview.js';
import { setupEnv } from './doc-helpers.js';

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const SAMPLE = join(__dirname, '..', 'samples', '4-보고서_디지털 행정 혁신 추진계획.hwpx');

describe('preview_open · preview_pages', () => {
  it('파일을 열면 쪽 수·크기, 쪽마다 SVG (kordoc 조판과 같은 쪽 수)', async () => {
    const meta = await previewOpen({ path: SAMPLE });
    const truth = (await renderDocumentToScene(readFileSync(SAMPLE), {})).scene.pages;
    expect(meta.page_count).toBe(truth.length);
    expect(meta.sizes).toEqual(truth.flatMap((p) => [p.width, p.height]));
    const r = await previewPages({ id: meta.id, pages: [1, 1, 0, meta.page_count + 3] });
    expect(r.pages.map((p) => p.page)).toEqual([1]);
    expect(r.pages[0].svg.startsWith('<svg')).toBe(true);
    previewClose({ id: meta.id });
  });

  it('같은 내용은 경로로 열든 바이트로 열든 같은 미리보기 (다시 짜지 않음)', async () => {
    const a = await previewOpen({ path: SAMPLE });
    const b = await previewOpen({ data_b64: readFileSync(SAMPLE).toString('base64') });
    expect(b.id).toBe(a.id);
    previewClose({ id: a.id });
    previewClose({ id: b.id });
  });

  it('여러 쪽 문서는 아무 쪽이나 꺼낸다', async () => {
    const md = Array.from({ length: 90 }, (_, i) => `${i + 1}. 가온시 문서 업무 개선 과제를 차례로 적어 쪽을 여러 장 채운다.`).join('\n\n');
    const path = join(env.work, '긴 문서.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
    const meta = await previewOpen({ path });
    expect(meta.page_count).toBeGreaterThan(2);
    const r = await previewPages({ id: meta.id, pages: [meta.page_count, 2] });
    expect(r.pages.map((p) => p.page)).toEqual([meta.page_count, 2]);
    expect(r.pages[0].svg).toContain(`data-page="${meta.page_count}"`);
    previewClose({ id: meta.id });
  });

  it('HWP 는 HWPX 로 바꿔 짠다 (쪽 다듬기·PDF 와 같은 조판)', async () => {
    const md = Array.from({ length: 70 }, (_, i) => `${i + 1}. 가온시 문서 업무 개선 과제를 차례로 적어 쪽을 채운다.`).join('\n\n');
    const hwp = Buffer.from(await hwpxToHwp(await markdownToHwpx(md)));
    const path = join(env.work, '변환.hwp');
    writeFileSync(path, hwp);
    const meta = await previewOpen({ path });
    const truth = (await renderDocumentToScene(Buffer.from(await hwpToHwpx(hwp)), {})).scene.pages.length;
    expect(meta.page_count).toBe(truth);
    const r = await previewPages({ id: meta.id, pages: [1] });
    expect(r.pages[0].svg.startsWith('<svg')).toBe(true);
    previewClose({ id: meta.id });
  });

  it('한글 문서가 아니거나 깨진 문서는 NO_LAYOUT (화면은 글 보기로)', async () => {
    const txt = join(env.work, '메모.txt');
    writeFileSync(txt, '글');
    await expect(previewOpen({ path: txt })).rejects.toThrow(/^NO_LAYOUT/);
    const broken = join(env.work, '깨진.hwpx');
    writeFileSync(broken, 'PK\u0003\u0004 잘린 파일');
    await expect(previewOpen({ path: broken })).rejects.toThrow(/^NO_LAYOUT/);
  });

  it('닫힌 미리보기는 PREVIEW_GONE', async () => {
    await expect(previewPages({ id: 'nope', pages: [1] })).rejects.toThrow(/^PREVIEW_GONE/);
  });
});

describe('미리보기 세션 장부', () => {
  const longDoc = async (name: string, n: number) => {
    const md = Array.from({ length: n }, (_, i) => `${i + 1}. ${name} 문서 업무 개선 과제를 차례로 적어 쪽을 채운다.`).join('\n\n');
    return Buffer.from(await markdownToHwpx(md));
  };

  it('다른 문서의 열기를 취소해도 보고 있는 문서는 그대로 (작업자째 끝내지 않음)', async () => {
    const a = await previewOpen({ data_b64: (await longDoc('가', 40)).toString('base64') });
    const ac = new AbortController();
    const b = previewOpen({ data_b64: (await longDoc('나', 400)).toString('base64') }, ac.signal);
    ac.abort();
    await expect(b).rejects.toThrow();
    const r = await previewPages({ id: a.id, pages: [1] });
    expect(r.pages[0].svg.startsWith('<svg')).toBe(true);
    previewClose({ id: a.id });
  });
});

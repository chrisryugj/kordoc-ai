/** HWP/HWPX → PDF 가 대체 렌더(rhwp)로 떨어졌을 때 — 조판이 미리보기(kordoc)와 다를 수 있으니 성공에 묻지 않고 알린다 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
/** 앞에서부터 몇 번 쪽 찍기를 실패시킬지 (1 이면 kordoc 쪽만 실패하고 rhwp 대체는 된다) */
const fail = vi.hoisted(() => ({ n: 0 }));
vi.mock('../src/core/export/chromium.js', async (orig) => {
  const real = await orig<typeof import('../src/core/export/chromium.js')>();
  return { ...real, pagesToPdf: (...a: Parameters<typeof real.pagesToPdf>) => (fail.n-- > 0 ? Promise.reject(new Error('쪽을 그리지 못했습니다')) : real.pagesToPdf(...a)) };
});

import { exportPdf } from '../src/core/export/index.js';
import { sample } from './doc-helpers.js';

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'export-fallback-')); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('PDF 로 저장 — 대체 렌더', () => {
  const src = sample('4-보고서_디지털 행정 혁신 추진계획.hwpx');

  it('쪽 그리기가 실패해 대체 렌더로 만들면 조판이 다를 수 있다고 알린다', async () => {
    fail.n = 1;
    const r = await exportPdf({ path: src, output_path: join(dir, '대체.pdf') }, new AbortController().signal);
    expect(existsSync(r.output_path)).toBe(true);
    expect(r.warnings?.join(' ')).toContain('원본과 다를 수 있습니다');
  }, 120_000);

  it('평소 경로로 만들면 알림이 없다', async () => {
    fail.n = 0;
    const r = await exportPdf({ path: src, output_path: join(dir, '평소.pdf') }, new AbortController().signal);
    expect(r.warnings).toBeUndefined();
  }, 120_000);

  it('대체 렌더 앞에서 멈추면 파일을 만들지 않는다', async () => {
    fail.n = 1;
    const ac = new AbortController();
    const { logger } = await import('../src/infra/logger.js');
    const spy = vi.spyOn(logger, 'warn').mockImplementation(() => { ac.abort(); });
    await expect(exportPdf({ path: src, output_path: join(dir, '멈춤.pdf') }, ac.signal)).rejects.toThrow();
    spy.mockRestore();
    expect(existsSync(join(dir, '멈춤.pdf'))).toBe(false);
  }, 120_000);
});

describe('빈 누름틀 안내 글자', () => {
  it('PDF 로 그리기 전에 비워 둔 누름틀만 공백으로 채운다 (rhwp 는 안내 글자를 찍는다)', async () => {
    const { blankGuides } = await import('../src/core/export/index.js');
    const { extractClickHereFields, fillHwpx, readBuiltinTemplate, resolveBuiltinTemplate } = await import('kordoc');
    const buf = readBuiltinTemplate(resolveBuiltinTemplate('gian')!);
    const fields = await extractClickHereFields(buf);
    const guided = fields.filter((f) => f.placeholder?.trim());
    expect(guided.length).toBeGreaterThan(1);
    const [kept, ...rest] = guided;
    const filled = new Uint8Array((await fillHwpx(buf, { [kept.name]: '채운 값' })).buffer);
    const out = await blankGuides(filled);
    const after = await extractClickHereFields(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);
    expect(after.find((f) => f.name === kept.name)?.value).toBe('채운 값');
    for (const f of rest) expect(after.find((x) => x.name === f.name)?.value).toBe(' ');
  });
});

describe('같은 이름 누름틀', () => {
  it('하나만 채운 같은 이름 누름틀은 채운 값을 지키고 빈 쪽만 공백으로', async () => {
    const { blankGuides } = await import('../src/core/export/index.js');
    const { extractClickHereFields, fillHwpx, readBuiltinTemplate, resolveBuiltinTemplate } = await import('kordoc');
    const JSZip = (await import('jszip')).default;
    const buf = readBuiltinTemplate(resolveBuiltinTemplate('gian')!);
    const target = (await extractClickHereFields(buf)).find((f) => f.placeholder?.trim())!;
    const zip = await JSZip.loadAsync(buf);
    const sec = Object.keys(zip.files).find((n) => /section0\.xml$/i.test(n))!;
    const orig = await zip.file(sec)!.async('text');
    const para = [...orig.matchAll(/<hp:p\b[\s\S]*?<\/hp:p>/g)].map((m) => m[0]).find((p) => p.includes(`name="${target.name}"`) || p.includes(target.placeholder!))!;
    const filled = await JSZip.loadAsync((await fillHwpx(buf, { [target.name]: '채운 값' })).buffer);
    filled.file(sec, (await filled.file(sec)!.async('text')).replace(/(<\/hs:sec>)/, `${para}$1`));
    const two = new Uint8Array(await filled.generateAsync({ type: 'uint8array' }));
    const out = await blankGuides(two);
    const vals = (await extractClickHereFields(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer)).filter((f) => f.name === target.name).map((f) => f.value);
    expect(vals).toEqual(['채운 값', ' ']);
  });
});

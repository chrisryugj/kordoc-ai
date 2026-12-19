/** 66차: 서식 맞추기가 읽기 경고를 버려 스캔 쪽이 빠져도 경고 없이 완료로 나왔다(한글로 바꾸기는 "글자 층이 없는 쪽" 을 알린다).
 *  글을 만드는 도중 멈춰도 _우리서식.hwpx 를 쓰고 완료로 끝났다 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import sharp from 'sharp';
import { setupEnv } from './doc-helpers.js';

const hook = vi.hoisted(() => ({ onCompat: null as null | (() => void) }));
vi.mock('../src/core/gongmun/rhwp-compat.js', async (orig) => {
  const real = await orig<typeof import('../src/core/gongmun/rhwp-compat.js')>();
  return { ...real, rhwpCompat: async (b: Uint8Array) => { const r = await real.rhwpCompat(b); hook.onCompat?.(); return r; } };
});
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const { extractStyle } = await import('../src/core/style/extract.js');
const { applyStyle } = await import('../src/core/style/apply.js');
let env: ReturnType<typeof setupEnv>;
let sample: string;
let mixed: string;

beforeAll(async () => {
  env = setupEnv();
  sample = join(env.work, '견본_보고서.hwpx');
  writeFileSync(sample, Buffer.from(await markdownToHwpx('# 가온시 도서관 운영 계획\n\n- 추진 배경\n  - 이용자가 늘어 열람석이 모자람\n', { gongmun: { preset: 'report' }, warnings: [] })));
  // 1쪽은 글자 층, 2쪽은 스캔(그림만)
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([595, 842]);
  for (let i = 0; i < 20; i++) p1.drawText(`Gaon city library plan line ${i + 1} with enough text to read.`, { x: 50, y: 780 - i * 20, size: 12, font });
  const png = await sharp({ create: { width: 800, height: 1100, channels: 3, background: '#f4f4f4' } }).png().toBuffer();
  doc.addPage([595, 842]).drawImage(await doc.embedPng(png), { x: 0, y: 0, width: 595, height: 842 });
  mixed = join(env.work, '혼합_스캔.pdf');
  writeFileSync(mixed, await doc.save());
});

describe('서식 맞추기: 읽기 경고와 멈춤', () => {
  it('스캔 쪽이 섞인 문서는 한글로 바꾸기와 같은 경고를 싣는다', async () => {
    const { format } = await extractStyle(sample);
    const r = await applyStyle({ source_paths: [mixed], format, output_dir: env.out });
    expect(r.results[0].ok).toBe(true);
    expect(r.results[0].warnings?.join('\n')).toMatch(/글자 층이 없는 쪽\(스캔\)이 있습니다/);
  }, 60_000);

  it('글을 다 만든 뒤 온 멈춤이면 결과를 쓰지 않는다', async () => {
    const { format } = await extractStyle(sample);
    const src = join(env.work, '내용.md');
    writeFileSync(src, '# 점검 결과\n\n- 점검 기간: 6. 1. ~ 6. 19.\n');
    const before = readdirSync(env.out).length;
    const ac = new AbortController();
    hook.onCompat = () => ac.abort(new DOMException('멈춤', 'AbortError'));
    try {
      await expect(applyStyle({ source_paths: [src], format, output_dir: env.out }, ac.signal)).rejects.toThrow();
    } finally {
      hook.onCompat = null;
    }
    expect(readdirSync(env.out).length).toBe(before);
  }, 60_000);
});

/** 66차: 쪽 나무에 3쪽이 있고 뿌리 /Count 만 2 인 PDF 에서 PDFium(쪽 그림·그림 저장·용량 줄이기의 그림 단계)이 셋째 쪽을 말없이 뺐다 */
import { describe, expect, it, vi } from 'vitest';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import { tempDir } from './tmp-dirs.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r66-count-');
const { pdfThumbs, pdfToImages } = await import('../src/core/pdf-pages/index.js');
const { renderPages } = await import('../src/core/render/index.js');

async function threeWithCountTwo(): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 3; i++) doc.addPage([595, 842]).drawText(`PAGE ${i}`, { x: 200, y: 400, size: 40, font });
  (doc.catalog.lookup(PDFName.of('Pages')) as never as { set: (k: PDFName, v: PDFNumber) => void }).set(PDFName.of('Count'), PDFNumber.of(2));
  const path = join(tempDir('kordoc-r66-countpdf-'), '세쪽.pdf');
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
  return path;
}

describe('/Count 가 틀린 PDF', () => {
  it('쪽 그림·그림 저장·쪽 수가 세 쪽 모두', async () => {
    const src = await threeWithCountTwo();
    const t = await pdfThumbs({ path: src, pages: '1-3', width: 80 });
    expect(t.pages.map((p: { page: number }) => p.page)).toEqual([1, 2, 3]);
    const out = tempDir('kordoc-r66-countout-');
    const img = await pdfToImages({ path: src, dpi: 72, format: 'png', output_dir: out });
    expect(img.files).toHaveLength(3);
    expect(readdirSync(img.output_dir).filter((f) => f.endsWith('.png'))).toHaveLength(3);
    const rp = await renderPages({ path: src, pages: '1-3' });
    expect(rp.page_count).toBe(3);
  }, 60_000);
});

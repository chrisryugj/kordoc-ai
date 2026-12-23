/** 97차 k30: PDF 작업에서 넣은 파일을 모두 빼고 빈 쪽만 남은 책상을 "그림으로 저장"하면 화면은 원본 경로(source)를 보낼 수 없다.
 *  엔진은 이름·폴더를 원본에서만 정해 "그림으로 바꿀 문서를 고르세요."로 거절했다(책상에는 저장할 쪽이 있다).
 *  → 원본이 없으면 PDF 저장(pdf_compose)과 같게 이름은 "PDF", 자리는 설정의 저장 위치(없으면 문서 폴더) */
import { readdirSync } from 'node:fs';
import { basename } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from './tmp-dirs.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r97k30-blank-');
const { pdfToImages } = await import('../src/core/pdf-pages/index.js');

describe('97차 k30: 빈 쪽만 남은 책상을 그림으로 저장', () => {
  it('원본 없이 쪽만 와도 "PDF_그림" 폴더에 저장한다', async () => {
    const out = tempDir('kordoc-r97k30-blankout-');
    const r = await pdfToImages({ items: [{ blank: { width: 595, height: 842 } }, { blank: { width: 842, height: 595 } }], format: 'png', dpi: 72, output_dir: out });
    expect(basename(r.output_dir)).toBe('PDF_그림');
    expect(readdirSync(r.output_dir).sort()).toEqual(['PDF_01.png', 'PDF_02.png']);
  }, 60_000);

  it('쪽도 원본도 없으면 종전대로 거절한다', async () => {
    await expect(pdfToImages({})).rejects.toThrow('그림으로 바꿀 문서를 고르세요.');
  });
});

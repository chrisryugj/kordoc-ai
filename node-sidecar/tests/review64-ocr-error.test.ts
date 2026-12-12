/** 64차 리뷰 L-OCR: OCR 실패 문장에 할 일이 없었다(kordoc 문장을 다듬기만: "PDF 파일을 읽을 수 없습니다", "빈 버퍼이거나 유효하지 않은 입력입니다.").
 *  다른 읽기와 같은 오류 문장 길(parseFailure, 읽을 수 있는 확장자인데 모르는 내용이면 손상 안내)로 */

import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r64-ocr-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { ocr } = await import('../src/core/ocr/index.js');
const { DAMAGED, IMAGE_DAMAGED } = await import('../src/core/errors.js');

const dir = tempDir('kordoc-ai-r64-ocr-');

describe('L-OCR: 실패 문장', () => {
  it('손상·가짜 PDF, 빈 그림은 할 일이 든 안내', async () => {
    writeFileSync(join(dir, 'fake.pdf'), 'hello world not a pdf');
    writeFileSync(join(dir, 'cut.pdf'), '%PDF-1.4\n1 0 obj\n<< /Type /Catalog');
    writeFileSync(join(dir, 'empty.png'), '');
    const out: Record<string, string | undefined> = {};
    for (const n of ['fake.pdf', 'cut.pdf', 'empty.png']) {
      const r = await ocr({ input_path: join(dir, n), save: false }, new AbortController().signal);
      expect(r.success).toBe(false);
      out[n] = r.error;
    }
    expect(out['fake.pdf']).toBe(DAMAGED);
    expect(out['cut.pdf']).toBe(DAMAGED);
    expect(out['empty.png']).toMatch(/빈 파일.*다시 받아/);
    expect(IMAGE_DAMAGED).toMatch(/그림/);
  }, 30_000);
});

/** 66차: PDF 작업 밖 기능(나누기·쪽 번호·용량 줄이기)은 파일을 통째로 읽어, 2GB 넘으면 영어 "File size … is greater than 2 GiB",
 *  0.5~2GB 는 엔진 스레드에 통째로 들었다. DOCX 합치기가 모두 실패하면 까닭 없이 한 줄이었다 */
import { describe, expect, it, vi } from 'vitest';
import { closeSync, openSync, ftruncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r66-size-');
const { splitPdf } = await import('../src/core/merge/concat-pdf.js');
const { pdfStamp } = await import('../src/core/export/index.js');
const { concatDocx } = await import('../src/core/merge/concat-docx.js');

/** 내용 없이 크기만 큰 파일 (성긴 파일이라 디스크를 쓰지 않는다) */
function sparse(path: string, size: number) {
  const fd = openSync(path, 'w');
  ftruncateSync(fd, size);
  closeSync(fd);
  return path;
}

describe('큰 PDF', () => {
  it('나누기·쪽 번호는 500MB 를 넘으면 읽기 전에 할 일과 함께 막는다', async () => {
    const big = sparse(join(tempDir('kordoc-r66-big-'), '큰.pdf'), 600 * 1024 * 1024);
    await expect(splitPdf({ file: big, mode: 'each' } as never, new AbortController().signal)).rejects.toThrow(/600MB라 한 번에 다루지 않습니다/);
    await expect(pdfStamp({ path: big, page_numbers: true })).rejects.toThrow(/한 번에 다루지 않습니다/);
  });
});

describe('워드 합치기', () => {
  it('모두 못 읽으면 파일마다 까닭을 적는다', async () => {
    const d = tempDir('kordoc-r66-docx-');
    const a = join(d, '가.docx');
    const b = join(d, '나.docx');
    writeFileSync(a, 'not a zip');
    writeFileSync(b, 'not a zip');
    await expect(concatDocx({ files: [a, b], output_path: join(d, '합본.docx') } as never, new AbortController().signal)).rejects.toThrow(/가\.docx: .*나\.docx: /);
  });
});

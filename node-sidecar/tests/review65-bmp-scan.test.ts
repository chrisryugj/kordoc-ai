/** 65차 screens-6: 파일 고르기의 "그림" 거르기로 BMP 를 골라도 목록(scan_paths)에서 늘 빠져, 엔진이 BMP 를 줄일 수 있는데도 그림 도구에 넣을 길이 없었다.
 *  그림 도구가 있는 여러 파일 화면만 pictures 로 함께 받고, 문서로 읽는 곳(찾기·접수함·PDF 작업·문서 정보)은 그대로 BMP 를 받지 않는다 */
import { expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r65-bmp-data-');
const { scanPaths, docInfo } = await import('../src/core/files/index.js');

it('BMP 는 pictures 를 준 목록에만 그림으로 담긴다 (폴더 안, 대문자 확장자도)', async () => {
  const dir = tempDir('kordoc-ai-r65-bmp-');
  mkdirSync(join(dir, '현장'));
  for (const n of ['현장/전경.BMP', '현장/메모.txt', '사진.bmp', '프로그램.exe', '~$사진.bmp']) writeFileSync(join(dir, n), 'BM');
  const names = (r: Awaited<ReturnType<typeof scanPaths>>) => r.files.map((f) => `${f.name}:${f.format}`).sort();
  const docs = await scanPaths([dir]);
  expect(names(docs)).toEqual(['메모.txt:txt']);
  const all = await scanPaths([dir], undefined, true);
  expect(names(all)).toEqual(['메모.txt:txt', '사진.bmp:image', '전경.BMP:image']);
  expect(all.skipped).toBe(1);
  expect((await scanPaths([join(dir, '사진.bmp')], undefined, true)).files).toHaveLength(1);
  expect((await docInfo(join(dir, '사진.bmp'))).format).toBe('unknown');
});

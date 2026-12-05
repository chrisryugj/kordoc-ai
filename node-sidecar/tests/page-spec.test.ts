/** 쪽 범위 표기 — "2-"(끝까지)·"1~2"·"1–2"(줄표 갈래)·전각 쉼표가 첫 쪽 하나로 줄지 않는다. 폴더 훑기 깊이 상한 알림 */

import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDoc } from '../src/core/converter/index.js';
import { kordocPages } from '../src/core/render/index.js';
import { tempDir } from './tmp-dirs.js';

describe('쪽 범위', () => {
  it('kordoc 이 읽는 꼴로 바꾼다', () => {
    expect(kordocPages('2-')).toBe('2-99999');
    expect(kordocPages('1~2, 4')).toBe('1-2,4');
    expect(kordocPages('1–2')).toBe('1-2');
    expect(kordocPages('1〜2，3')).toBe('1-2,3');
    expect(kordocPages('1～2')).toBe('1-2');
  });

  it('문서 읽기: 표기가 달라도 고른 쪽을 모두 읽는다, 못 읽는 표기는 알린다', async () => {
    const { PDFDocument, StandardFonts } = await import('pdf-lib');
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    for (const n of [1, 2, 3]) pdf.addPage([595, 842]).drawText(`Page number ${n} body text`, { x: 50, y: 700, size: 18, font });
    const path = join(tempDir('kordoc-pages-'), 'three.pdf');
    writeFileSync(path, await pdf.save());
    const read = async (pages: string) => (await parseDoc(path, { pages, ocr: 'off' })).markdown;
    for (const spec of ['2-', '2~3', '2–3']) {
      const md = await read(spec);
      expect(md, spec).toContain('Page number 2');
      expect(md, spec).toContain('Page number 3');
      expect(md, spec).not.toContain('Page number 1');
    }
    expect(await read('1，3')).toContain('Page number 3');
    await expect(parseDoc(path, { pages: '2쪽부터' })).rejects.toThrow(/읽지 못했습니다/);
  });
});

describe('폴더 훑기', () => {
  it('12단계보다 깊은 폴더의 문서는 담지 못했다고 알린다 (말없이 빼지 않는다)', async () => {
    const { mkdirSync } = await import('node:fs');
    const { scanPaths } = await import('../src/core/files/index.js');
    const root = tempDir('kordoc-deep-');
    writeFileSync(join(root, '얕은.md'), '# 얕은');
    const deep = join(root, ...Array.from({ length: 14 }, (_, i) => `d${i}`));
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, '깊은.md'), '# 깊은');
    const r = await scanPaths([root]);
    expect(r.files.map((f) => f.name)).toEqual(['얕은.md']);
    expect(r.truncated).toBe(true);
    const shallow = await scanPaths([join(root, '얕은.md')]);
    expect(shallow.truncated).toBeUndefined();
    // 깊기만 하고 빈 폴더는 빠진 것이 없다
    const empty = tempDir('kordoc-deep-empty-');
    mkdirSync(join(empty, ...Array.from({ length: 14 }, (_, i) => `e${i}`)), { recursive: true });
    writeFileSync(join(empty, '문서.md'), '# 문서');
    expect((await scanPaths([empty])).truncated).toBeUndefined();
  });
});

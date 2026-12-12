/** 64차 리뷰 M6: 입력 크기만큼 인자를 펼쳐 넘기는 곳(Math.max(...배열)·push(...배열))이 약 12.5만 개를 넘으면 영어 RangeError
 *  (Maximum call stack size exceeded)로 죽었다. 13만 줄 CSV 글 보기, 15만 줄 엑셀 만들기, 큰 배열이 든 PDF 의 쪽 검사 */

import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r64-spread-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { convert } = await import('../src/core/converter/index.js');
const { buildXlsx } = await import('../src/core/excel/xlsx.js');
const { unreadablePages, pruneForeignPages } = await import('../src/core/export/pdf-safe.js');

const dir = tempDir('kordoc-ai-r64-spread-');
const N = 150_000;
const csv = join(dir, '명부.csv');
writeFileSync(csv, ['행정기관명,수신자,경유', ...Array.from({ length: N }, (_, i) => `기관${i},수신${i},경유${i}`)].join('\n'));
const ac = () => new AbortController().signal;

describe('M6: 큰 입력의 펼친 인자', () => {
  it('15만 줄 CSV 글 보기', async () => {
    const r = await convert({ path: csv, format: 'md', save: false }, ac());
    expect(r.content).toContain('기관149999');
  }, 60_000);

  it('엑셀 만들기: 15만 줄 시트', async () => {
    const rows = Array.from({ length: N }, (_, i) => [`a${i}`, `b${i}`]);
    const x = await buildXlsx([{ name: '표', rows }]);
    expect(x.length).toBeGreaterThan(0);
  }, 60_000);

  it('PDF 쪽 검사: 자원에 20만 칸 배열이 든 PDF', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([100, 100]);
    const big = d.context.obj(Array.from({ length: 200_000 }, (_, i) => PDFNumber.of(i)));
    page.node.Resources()!.set(PDFName.of('Big'), d.context.register(big));
    const doc = await PDFDocument.load(await d.save());
    expect(unreadablePages(doc).size).toBe(0);
    expect(pruneForeignPages(doc)).toBeGreaterThanOrEqual(0);
  }, 60_000);
});

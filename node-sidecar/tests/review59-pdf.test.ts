/** 59차: PDF 작업(pdf_open·pdf_thumbs·pdf_compose)에 넣는 PDF 의 쪽 수 상한·쪽 나무 손상 */

import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { toUserError } from '../src/core/errors.js';
import { pdfCompose, pdfOpen } from '../src/core/pdf-pages/index.js';
import { MAX_WORK_PAGES } from '../src/core/pdf-pages/tree.js';
import { tempDir } from './tmp-dirs.js';
import { budget } from './cpu-time.js';

/** 파일 이름을 뺀 글에 영어 낱말(네 글자 이상)이 있는가 */
const english = (s: string) => /[A-Za-z]{4,}/.test(s.replace(/[^\s]+\.(hwpx?|pdf)/g, ''));

/** 손으로 짠 PDF (교차 참조표를 맞게) */
export function handPdf(objs: Array<[number, string]>): Buffer {
  let s = '%PDF-1.7\n';
  const offs: number[] = [];
  for (const [n, body] of objs) { offs[n] = s.length; s += `${n} 0 obj\n${body}\nendobj\n`; }
  const max = Math.max(...objs.map(([n]) => n));
  const xref = s.length;
  s += `xref\n0 ${max + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= max; i++) s += offs[i] != null ? `${String(offs[i]).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n';
  return Buffer.from(`${s}trailer\n<< /Size ${max + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}
const dir = tempDir('kordoc-r59-pdf-');
const put = (name: string, b: Uint8Array) => { const p = join(dir, name); writeFileSync(p, b); return p; };
const content: [number, string] = [9, '<< /Length 0 >>\nstream\n\nendstream'];
const page = (parent: number) => `<< /Type /Page /Parent ${parent} 0 R /MediaBox [0 0 595 842] /Contents 9 0 R >>`;
const shown = (p: Promise<unknown>) => p.then(() => '', (e: Error) => (toUserError(e) as Error).message);

describe('59차 M2: 작은 PDF 가 쪽 수를 부풀림', () => {
  it('같은 가지를 겹겹이 가리켜 100만 쪽이라 하는 12KB PDF 는 할 일을 적어 거절', async () => {
    const kids = (ref: string, n: number) => Array(n).fill(ref).join(' ');
    const p = put('fan.pdf', handPdf([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, `<< /Type /Pages /Kids [${kids('4 0 R', 1000)}] /Count 1000000 >>`],
      [4, `<< /Type /Pages /Parent 2 0 R /Kids [${kids('3 0 R', 1000)}] /Count 1000 >>`], [3, page(4)], content]));
    const t = Date.now();
    const msg = await shown(pdfOpen({ path: p }));
    expect(Date.now() - t).toBeLessThan(budget(5000));
    expect(msg).toMatch(/쪽 목록이 손상/);
    expect(english(msg), msg).toBe(false);
  });

  it('같은 쪽 객체를 Kids 에 1만 번 넣은 PDF 도 거절', async () => {
    const p = put('same.pdf', handPdf([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, `<< /Type /Pages /Kids [${Array(10000).fill('3 0 R').join(' ')}] /Count 10000 >>`], [3, page(2)], content]));
    expect(await shown(pdfOpen({ path: p }))).toMatch(/쪽 목록이 손상/);
  });

  it('쪽 나무가 자기를 가리키면 엔진 오류(Maximum call stack) 대신 손상 안내', async () => {
    const p = put('cycle.pdf', handPdf([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, '<< /Type /Pages /Kids [2 0 R 3 0 R] /Count 2 >>'], [3, page(2)], content]));
    const msg = await shown(pdfOpen({ path: p }));
    expect(msg).toMatch(/쪽 목록이 손상/);
    expect(english(msg), msg).toBe(false);
  });

  it(`쪽이 ${MAX_WORK_PAGES}쪽을 넘는 PDF 는 나눠 넣으라고 거절, 상한까지는 연다`, async () => {
    const make = async (n: number) => {
      const d = await PDFDocument.create();
      for (let i = 0; i < n; i++) d.addPage([200, 300]);
      return d.save();
    };
    const over = put('over.pdf', await make(MAX_WORK_PAGES + 1));
    expect(await shown(pdfOpen({ path: over }))).toMatch(new RegExp(`${(MAX_WORK_PAGES + 1).toLocaleString('ko-KR')}쪽 PDF는 .*나눠`));
    const ok = put('ok.pdf', await make(MAX_WORK_PAGES));
    expect((await pdfOpen({ path: ok })).page_count).toBe(MAX_WORK_PAGES);
  }, 60_000);
});

describe('59차 L1: 깨진 PDF 는 영어 오류 대신 손상 안내', () => {
  it('MediaBox 가 숫자가 아님', async () => {
    const p = put('box.pdf', handPdf([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'], [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 /a (b)] /Contents 9 0 R >>'], content]));
    const msg = await shown(pdfOpen({ path: p }));
    expect(msg).toMatch(/손상/);
    expect(english(msg), msg).toBe(false);
  });

  it('뒤가 잘린 PDF', async () => {
    const d = await PDFDocument.create();
    for (let i = 0; i < 20; i++) d.addPage([595, 842]);
    const b = await d.save();
    const msg = await shown(pdfOpen({ path: put('cut.pdf', b.subarray(0, Math.floor(b.length * 0.6))) }));
    expect(english(msg), msg).toBe(false);
  });

  it('없는 내용 객체를 가리키는 쪽도 A4로 맞춰 저장한다 (빈 내용으로)', async () => {
    const p = put('nocontents.pdf', handPdf([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'], [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 77 0 R >>']]));
    const r = await pdfCompose({ output_dir: dir, source: p, fit_a4: true, outputs: [{ name: 'a4', pages: [{ path: p, page: 1 }] }] }, new AbortController().signal);
    expect(r.outputs[0].page_count).toBe(1);
  });
});

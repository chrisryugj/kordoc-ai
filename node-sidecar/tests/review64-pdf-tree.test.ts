/** 64차 리뷰 M3: PDF 작업 화면 밖 PDF 동작(쪽 수·뽑기·나누기·합치기·합본·쪽 번호·용량 줄이기)도 쪽 나무를 펼치기 전에 본다.
 *  순환 쪽 나무는 pdf-lib 이 되부름으로 펼치다 영어 "Maximum call stack" 으로 죽었고, 같은 가지를 겹쳐 가리킨 작은 파일은
 *  K×K 쪽으로 펼쳐져 나누기가 파일 수천 개를 썼다 */

import { describe, it, expect } from 'vitest';
import { readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r64-tree-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { getPdfPageCount, extractPdfPages, splitPdf, mergeFiles } = await import('../src/core/merge/index.js');
const { bundlePdf, pdfStamp } = await import('../src/core/export/index.js');
const { pdfShrink } = await import('../src/core/pdf-shrink/index.js');
const { errorText } = await import('../src/core/errors.js');

const dir = tempDir('kordoc-ai-r64-tree-');

function pdf(objs: string[]): Buffer {
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** 자기를 가리키는 쪽 나무 (238바이트 꼴) */
const cyc = join(dir, 'cyc.pdf');
writeFileSync(cyc, pdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [2 0 R] /Count 1 >>']));
/** 가지 하나를 K 번, 쪽 하나를 K 번 가리킨 나무 (K×K 쪽) */
const K = 20;
const fan = join(dir, 'fan.pdf');
writeFileSync(fan, pdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  `<< /Type /Pages /Kids [${Array(K).fill('3 0 R').join(' ')}] /Count ${K * K} >>`,
  `<< /Type /Pages /Parent 2 0 R /Kids [${Array(K).fill('4 0 R').join(' ')}] /Count ${K} >>`,
  '<< /Type /Page /Parent 3 0 R /MediaBox [0 0 100 100] >>',
]));
/** 겹침 없이 쪽이 상한(5,000)을 넘는 나무 */
const many = join(dir, 'many.pdf');
const N = 5001;
writeFileSync(many, pdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  `<< /Type /Pages /Kids [${Array.from({ length: N }, (_, i) => `${i + 3} 0 R`).join(' ')}] /Count ${N} >>`,
  ...Array.from({ length: N }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'),
]));
const good = join(dir, 'good.pdf');

const shown = async (p: Promise<unknown>) => p.then(() => 'OK', (e: unknown) => errorText(e));
const ac = () => new AbortController().signal;

describe('M3: PDF 작업 화면 밖 PDF 동작의 쪽 나무 검사', () => {
  it('쪽 수: 순환은 손상, 겹친 가지도 손상, 5,001쪽은 상한 안내', async () => {
    expect(await shown(getPdfPageCount(cyc))).toMatch(/쪽 목록이 손상/);
    expect(await shown(getPdfPageCount(fan))).toMatch(/쪽 목록이 손상/);
    expect(await shown(getPdfPageCount(many))).toMatch(/5,001쪽 PDF는.*5,000쪽까지/);
  });

  it('뽑기·나누기: 순환·겹친 나무는 손상 안내, 나누기 폴더에 파일을 쓰지 않는다', async () => {
    expect(await shown(extractPdfPages({ file: cyc, output_path: join(dir, '뽑기.pdf'), pages: '1' }, ac()))).toMatch(/쪽 목록이 손상/);
    expect(existsSync(join(dir, '뽑기.pdf'))).toBe(false);
    expect(await shown(splitPdf({ file: cyc, output_dir: join(dir, '나누기c') }, ac()))).toMatch(/쪽 목록이 손상/);
    expect(await shown(splitPdf({ file: fan, output_dir: join(dir, '나누기f') }, ac()))).toMatch(/쪽 목록이 손상/);
    const made = existsSync(join(dir, '나누기f')) ? readdirSync(join(dir, '나누기f')) : [];
    expect(made).toEqual([]);
  });

  it('합치기(merge_files native): 순환 파일은 한국어 까닭과 함께 빼고 나머지를 합친다', async () => {
    const d = await PDFDocument.create();
    d.addPage([100, 100]);
    writeFileSync(good, await d.save());
    const r = await mergeFiles({ files: [cyc, fan, good], output_path: join(dir, '합본.pdf'), mode: 'native' }, ac());
    expect(r.file_count).toBe(1);
    expect(r.failed.map((f) => f.path)).toEqual([cyc, fan]);
    for (const f of r.failed) expect(f.error).toMatch(/쪽 목록이 손상/);
  });

  it('합본 PDF·쪽 번호·용량 줄이기: 손상 안내', async () => {
    const b = await bundlePdf({ paths: [cyc, fan], output_path: join(dir, '합본2.pdf') }, ac()).catch((e: unknown) => e);
    expect(errorText(b)).toMatch(/쪽 목록이 손상/);
    expect(await shown(pdfStamp({ path: cyc, page_numbers: true }, ac()))).toMatch(/쪽 목록이 손상/);
    expect(await shown(pdfStamp({ path: many, page_numbers: true }, ac()))).toMatch(/5,001쪽 PDF는/);
    expect(await shown(pdfShrink({ path: fan, level: 'normal' }, ac()))).toMatch(/쪽 목록이 손상/);
  });
});

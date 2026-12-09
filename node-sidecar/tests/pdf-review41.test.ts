/** 41차 리뷰: PDF 작업 화면
 *  바뀐 파일을 다시 넣은 칩 · 복제한 쪽의 그림 중복 · 두 쪽이 같이 쓰는 내용 배열의 쪽 번호 · /Count 불일치 · 같은 크기·시각의 임시 PDF */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString, StandardFonts, decodePDFRawStream } from 'pdf-lib';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { call, setupEnv } from './doc-helpers.js';
import { securedPdf } from './fixtures/secured-pdf.js';
import { progressScope, sendProgress } from '../src/infra/progress.js';
import { pdfCompose } from '../src/core/pdf-pages/index.js';

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const load = (p: string) => PDFDocument.load(readFileSync(p));
async function labelled(name: string, labels: string[]): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const t of labels) doc.addPage([595, 842]).drawText(t, { x: 60, y: 700, size: 40, font });
  const p = join(env.work, name);
  writeFileSync(p, await doc.save());
  return p;
}
/** 쪽 내용 흐름을 풀어 이은 글 (Helvetica 글은 그대로, 쪽 번호 "- n -" 는 16진으로 들어간다) */
function pageText(doc: PDFDocument, i: number): string {
  const c = doc.getPage(i).node.Contents();
  const refs = c instanceof PDFArray ? c.asArray() : c ? [c] : [];
  return refs.map((ref) => {
    const st = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
    return st instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(st).decode()).toString('latin1') : '';
  }).join('\n').toUpperCase();
}
const hex = (s: string) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();
const labelsOn = (doc: PDFDocument, i: number, max: number) => Array.from({ length: max }, (_, k) => k + 1).filter((n) => pageText(doc, i).includes(hex(`- ${n} -`)));

describe('41차: PDF 작업', () => {
  it('넣은 뒤 바뀐 파일을 다시 넣으면 새 칩은 그 판에서, 옛 칩은 막는다 (새 칩의 쪽이 새 판의 다른 쪽으로 저장되던 것)', async () => {
    const src = await labelled('보고.pdf', ['A1', 'A2', 'A3']);
    await call('pdf_open', { path: src });
    await labelled('보고.pdf', ['COVER', 'A1', 'A2', 'A3']);
    const again = await call('pdf_open', { path: src });
    const r = await call('pdf_compose', { source: src, outputs: [{ name: '새칩', pages: [{ path: again.source, page: 3 }] }] });
    expect(pageText(await load(r.outputs[0].output_path), 0)).toContain(hex('A2'));
    await expect(call('pdf_compose', { source: src, outputs: [{ name: '옛칩', pages: [{ path: src, page: 2 }] }] })).rejects.toThrow(/원본 ".+" 이\(가\) 바뀌었습니다/);
  });

  it('같은 쪽을 세 번 넣어도 그 쪽의 그림은 한 벌만 싣는다', async () => {
    const doc = await PDFDocument.create();
    const raw = Buffer.alloc(600 * 600 * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
    const img = await doc.embedJpg(await sharp(raw, { raw: { width: 600, height: 600, channels: 3 } }).jpeg({ quality: 90 }).toBuffer());
    doc.addPage([595, 842]).drawImage(img, { x: 50, y: 200, width: 495, height: 495 });
    const src = join(env.work, '그림쪽.pdf');
    writeFileSync(src, await doc.save());
    const r = await call('pdf_compose', { source: src, page_numbers: true, outputs: [{ name: '세번', pages: [1, 1, 1].map((page) => ({ path: src, page })) }] });
    const d = await load(r.outputs[0].output_path);
    const images = d.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFStream && o.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
    expect(d.getPageCount()).toBe(3);
    expect(images).toHaveLength(1);
    expect([0, 1, 2].map((i) => labelsOn(d, i, 3))).toEqual([[1], [2], [3]]);
  });

  it('두 쪽이 내용 배열 하나를 같이 쓰는 원본도 쪽 번호가 쪽마다 하나', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([595, 842]).drawText('SAME', { x: 60, y: 700, size: 40, font });
    doc.addPage([595, 842]);
    const tmp = await PDFDocument.load(await doc.save());
    const [q1, q2] = tmp.getPages();
    const c = q1.node.Contents()!;
    const arrRef = tmp.context.register(tmp.context.obj((c instanceof PDFArray ? c : tmp.context.obj([q1.node.get(PDFName.of('Contents'))!])).asArray()));
    q1.node.set(PDFName.of('Contents'), arrRef);
    q2.node.set(PDFName.of('Contents'), arrRef);
    const src = join(env.work, '같이쓰는내용.pdf');
    writeFileSync(src, await tmp.save({ useObjectStreams: false }));
    const stamped = await load((await call('pdf_stamp', { path: src, page_numbers: true })).output_path);
    expect([labelsOn(stamped, 0, 2), labelsOn(stamped, 1, 2)]).toEqual([[1], [2]]);
    const bundled = await load((await call('bundle_pdf', { paths: [src], page_numbers: true })).output_path);
    expect([labelsOn(bundled, 0, 2), labelsOn(bundled, 1, 2)]).toEqual([[1], [2]]);
  });

  it('/Count 가 실제 쪽 수와 달라도 쪽 수와 쪽 목록이 같다', async () => {
    const src = join(env.work, '쪽수틀림.pdf');
    const ok = Buffer.from(await (await (async () => { const d = await PDFDocument.create(); for (let i = 0; i < 3; i++) d.addPage([595, 842]); return d; })()).save({ useObjectStreams: false }));
    writeFileSync(src, Buffer.from(ok.toString('latin1').replace('/Count 3', '/Count 2'), 'latin1'));
    const o = await call('pdf_open', { path: src });
    expect(o.page_count).toBe(o.pages.length);
    expect(o.page_count).toBe(3);
  });

  it('PDF 가 아닌 원본의 내용만 바뀌면(크기·수정 시각 그대로) 임시 PDF 를 새로 만든다', async () => {
    const md = join(env.work, '같은크기.md');
    writeFileSync(md, '# AAAAAAAA\n\nfirst version');
    utimesSync(md, 1700000000, 1700000000);
    const a = await call('pdf_open', { path: md });
    writeFileSync(md, '# BBBBBBBB\n\nother version');
    utimesSync(md, 1700000000, 1700000000);
    const b = await call('pdf_open', { path: md });
    expect(b.source).not.toBe(a.source);
  }, 120_000);

  it('보안 PDF 를 쪽마다 나눌 때 쪽 그림 진행은 파일 단계 안에서 낸다 (막대가 1/12 → 10/12 → 2/12 로 오가던 것)', async () => {
    const SEC = join(env.work, '보안12.pdf');
    writeFileSync(SEC, securedPdf(12));
    const seen: Array<{ message: string; scoped: boolean }> = [];
    vi.mocked(sendProgress).mockImplementation((d: { message?: string }) => { seen.push({ message: String(d.message ?? ''), scoped: !!progressScope.getStore() }); });
    try {
      const outputs = Array.from({ length: 12 }, (_, i) => ({ name: `sec_${i + 1}`, pages: [{ path: SEC, page: i + 1 }] }));
      await pdfCompose({ source: SEC, outputs, output_dir: join(env.out, 'sec-split') }, new AbortController().signal);
    } finally {
      vi.mocked(sendProgress).mockReset();
    }
    const inner = seen.filter((x) => /그림으로/.test(x.message));
    expect(inner.length).toBeGreaterThan(0);
    expect(inner.every((x) => x.scoped)).toBe(true);
  }, 120_000);

  it('문서 안 링크는 결과 쪽으로 다시 잇고, 결과에 없는 쪽을 가리키는 링크는 빼고 알린다 (목차 링크가 모두 죽던 것)', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const ps = ['TOC', 'CH1', 'CH2'].map((t) => { const pg = doc.addPage([595, 842]); pg.drawText(t, { x: 60, y: 700, size: 30, font }); return pg; });
    const link = (dest: unknown) => doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 600, 200, 620], Border: [0, 0, 0], ...dest as object }));
    // 쪽 참조 대상(→ CH2) 과 이름 붙은 대상(→ CH1, /Names /Dests 나무)
    const toCh2 = link({ Dest: [ps[2].ref, PDFName.of('Fit')] });
    const toCh1 = link({ A: { S: 'GoTo', D: PDFString.of('ch1') } });
    ps[0].node.set(PDFName.of('Annots'), doc.context.obj([toCh2, toCh1]));
    doc.catalog.set(PDFName.of('Names'), doc.context.obj({ Dests: { Names: [PDFString.of('ch1'), [ps[1].ref, PDFName.of('Fit')]] } }));
    const src = join(env.work, '목차링크.pdf');
    writeFileSync(src, await doc.save());
    const r = await call('pdf_compose', { source: src, outputs: [{ name: '목차와2장', pages: [{ path: src, page: 1 }, { path: src, page: 3 }] }] });
    expect(r.outputs[0].notice).toMatch(/링크 1개/);
    const d = await load(r.outputs[0].output_path);
    const annots = d.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    expect(annots.size()).toBe(1);
    const dest = annots.lookup(0, PDFDict).lookup(PDFName.of('Dest'), PDFArray);
    expect(dest.get(0)).toBe(d.getPage(1).ref);
  });
});

/** 61차 M: 워드·엑셀·PPT → PDF 가 사진을 data URI 로 HTML 하나에 넣어 브라우저로 보냈다(사진 20MB 에 엔진·브라우저 1,886MB).
 *  그림은 임시 폴더 파일로 두고 HTML 은 그 파일 이름으로 건다. 끝나면 폴더를 지우고, PDF 에 임시 경로가 남지 않는다.
 *  진짜 브라우저(Edge·Chrome)로 찍는다: 없는 PC 에서는 건너뛴다 */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
/** 브라우저로 보낸 HTML 과 그림 폴더 */
const sent = vi.hoisted(() => [] as Array<{ html: string; assets?: string }>);
vi.mock('../src/core/export/chromium.js', async (orig) => {
  const real = await orig<typeof import('../src/core/export/chromium.js')>();
  return { ...real, htmlToPdf: (html: string, signal?: AbortSignal, assets?: string) => { sent.push({ html, assets }); return real.htmlToPdf(html, signal, assets); } };
});

import { findBrowsers } from '../src/core/export/chromium.js';
import { call, setupEnv } from './doc-helpers.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/** 사진(압축이 안 되는 잡음 PNG) 두 장이 든 워드 문서 */
async function photoDocx(path: string): Promise<number> {
  const sharp = (await import('sharp')).default;
  const w = 700, h = 500;
  const noise = Buffer.alloc(w * h * 3);
  const pngs: Buffer[] = [];
  for (const seed of [1, 2]) {
    for (let i = 0; i < noise.length; i++) noise[i] = ((i + seed * 7919) * 2654435761) >>> 24;
    pngs.push(await sharp(noise, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer());
  }
  const pic = (id: string) => `<w:p><w:r><w:drawing><a:graphic xmlns:a="${A}"><a:blip r:embed="${id}"/></a:graphic></w:drawing></w:r></w:p>`;
  const zip = new JSZip();
  zip.file('word/document.xml', `${HEAD}<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p><w:r><w:t>현장 사진</w:t></w:r></w:p>${pic('rId7')}${pic('rId8')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="${R}/image" Target="media/image1.png"/><Relationship Id="rId8" Type="${R}/image" Target="media/image2.png"/></Relationships>`);
  zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file('_rels/.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/media/image1.png', pngs[0]);
  zip.file('word/media/image2.png', pngs[1]);
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));
  return pngs[0].length + pngs[1].length;
}

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
const leftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith('kordoc-ai-chrome-img-'));

describe('61차: 글 변환 PDF 의 그림은 파일로', () => {
  it.skipIf(!findBrowsers().length)('사진을 data URI 로 넣지 않고 임시 폴더 파일로 걸어 PDF 에 그린다. 끝나면 폴더를 지운다', async () => {
    const before = leftovers();
    const src = join(env.work, '현장사진.docx');
    const photos = await photoDocx(src);
    const r = await call('export_pdf', { path: src, output_path: join(env.out, '현장사진.pdf') });
    const pdf = readFileSync(r.output_path);
    // 사진 두 장이 PDF 에 그려졌다 (파일 주소로 건 그림이 막히지 않았다)
    expect(pdf.toString('latin1').match(/\/Subtype\s*\/Image/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(sent).toHaveLength(1);
    expect(sent[0].assets).toBeTruthy();
    expect(sent[0].html.includes('data:image')).toBe(false);
    expect(sent[0].html.length).toBeLessThan(photos / 10);
    // PDF 에 임시 폴더 경로가 남지 않는다 (제목·주소 등)
    const doc = await PDFDocument.load(pdf, { updateMetadata: false });
    expect(doc.getTitle()).toBe('현장사진');
    expect(pdf.toString('latin1').includes('kordoc-ai-chrome-img')).toBe(false);
    expect(leftovers()).toEqual(before);
  }, 120_000);
});

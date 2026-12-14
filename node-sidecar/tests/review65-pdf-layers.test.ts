/** 65차: 레이어(선택적 콘텐츠)를 꺼 둔 PDF 를 합치기·나누기·쪽 정리에 넣으면 꺼진 내용이 결과에 드러났다.
 *  켜짐·꺼짐은 문서 카탈로그(/OCProperties)에 있는데 쪽만 옮기기 때문이다 → 꺼진 레이어를 쓰는 쪽은 보이는 그대로 쪽 그림으로 넣고 알린다 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, StandardFonts, type PDFRef } from 'pdf-lib';
import sharp from 'sharp';
import { call, setupEnv } from './doc-helpers.js';
import { pdfPageTexts, renderPdfPage } from '../src/core/pdf-pages/work.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

type Config = (memo: PDFRef, base: PDFRef, ctx: PDFDocument['context']) => Record<string, unknown>;
/** 1쪽은 메모 레이어를 쓰고(본문은 위, 메모는 아래), 2쪽은 쓰지 않는다 */
async function layered(name: string, config: Config, size: [number, number] = [595, 842]): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const c = doc.context;
  const memo = c.register(c.obj({ Type: 'OCG', Name: PDFString.of('memo') }));
  const base = c.register(c.obj({ Type: 'OCG', Name: PDFString.of('base') }));
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage(size);
    page.drawText(`VISIBLE BODY ${i + 1}`, { x: 60, y: size[1] * 0.8, size: 30, font });
    page.node.Resources()!.set(PDFName.of('Properties'), c.obj({ MC0: i ? base : memo }));
    const f = page.node.newFontDictionary('F9', font.ref);
    const st = c.register(c.stream(`/OC /MC0 BDC BT ${f.toString()} 34 Tf 60 ${size[1] * 0.4} Td (${i ? 'SHOWN' : 'HIDDEN'} LAYER) Tj ET EMC`));
    (page.node.get(PDFName.of('Contents')) instanceof PDFArray ? page.node.Contents() as PDFArray : page.node.normalizedEntries().Contents!).push(st);
  }
  doc.catalog.set(PDFName.of('OCProperties'), c.obj({ OCGs: [memo, base], D: config(memo, base, c) as never }));
  const path = join(env.work, name);
  writeFileSync(path, await doc.save());
  return path;
}

/** 쪽 아래 반(메모 자리)에 검은 화소가 있나 */
async function inkBelow(path: string, n = 1): Promise<boolean> {
  const { page } = await renderPdfPage({ path, n, width: 600, format: 'png' });
  const top = Math.round(page!.pxHeight / 2);
  const { channels } = await sharp(await sharp(page!.data).flatten({ background: '#fff' }).extract({ left: 0, top, width: page!.pxWidth, height: page!.pxHeight - top }).png().toBuffer()).stats();
  return channels[0].min < 128;
}

const OFF: Config = (memo, base) => ({ Order: [memo, base], OFF: [memo], ON: [base] });

describe('꺼진 레이어가 든 PDF', () => {
  it.each([['OFF 목록', OFF], ['바탕이 꺼짐(BaseState)', (_m: PDFRef, base: PDFRef) => ({ BaseState: 'OFF', ON: [base] })]] as Array<[string, Config]>)('%s: 쪽 정리·A4 맞추기·합본·합치기·나누기 결과에서도 안 보이고 알린다', async (kind, config) => {
    const src = await layered(`도면 ${kind}.pdf`, config);
    expect(await inkBelow(src)).toBe(false);
    const pages = [{ path: src, page: 1 }, { path: src, page: 2 }];
    const composed = await call('pdf_compose', { source: src, outputs: [{ name: '정리', pages }] });
    const fitted = await call('pdf_compose', { source: src, fit_a4: true, outputs: [{ name: '맞춤', pages }] });
    const bundle = await call('bundle_pdf', { paths: [src] });
    const merged = await call('merge_files', { files: [src, src], output_path: join(env.out, `합침 ${kind}.pdf`), mode: 'native' });
    const split = await call('split_pdf', { input_path: src, mode: 'each', output_dir: join(env.out, `나눔 ${kind}`) });
    for (const path of [composed.outputs[0].output_path, fitted.outputs[0].output_path, bundle.output_path, merged.output_path, split.output_files[0]]) {
      expect(await inkBelow(path), path).toBe(false);
      expect((await pdfPageTexts(path)).join(' ')).not.toContain('HIDDEN');
    }
    expect((await call('pdf_open', { path: src })).secured).toBe(true);
    expect(composed.secured).toEqual([src]);
    expect(fitted.secured).toEqual([src]);
    for (const note of [bundle.warnings?.join(' '), merged.warnings?.join(' '), split.notice]) expect(note).toMatch(/꺼 둔 레이어.*쪽을 그림으로/);
    // 꺼진 레이어를 쓰지 않는 쪽은 글자 그대로 옮긴다
    expect((await pdfPageTexts(composed.outputs[0].output_path))[1]).toMatch(/VISIBLE BODY 2[\s\S]*SHOWN LAYER/);
  }, 60_000);

  it('자동 상태(AS)로 화면에서 꺼지는 레이어도 같게', async () => {
    const src = await layered('자동 상태.pdf', (memo, base, c) => {
      c.lookup(memo, PDFDict).set(PDFName.of('Usage'), c.obj({ View: { ViewState: 'OFF' } }));
      return { Order: [memo, base], AS: [{ Event: 'View', Category: ['View'], OCGs: [memo, base] }] };
    });
    expect((await call('bundle_pdf', { paths: [src] })).warnings?.join(' ')).toMatch(/꺼 둔 레이어/);
  }, 60_000);

  // PDFium 은 레이어마다 적힌 화면 상태(/Usage /View)를 AS 없이도 따르고 OFF 목록보다 앞세운다: 쪽 그림에 꺼 둔 메모가 그대로 찍혔다
  const usage = (c: PDFDocument['context'], ref: PDFRef, state: string) => c.lookup(ref, PDFDict).set(PDFName.of('Usage'), c.obj({ View: { ViewState: state } }));
  it.each([
    ['OFF 인데 화면 상태는 ON', (memo, _b, c) => { usage(c, memo, 'ON'); return { OFF: [memo] }; }],
    ['다른 이벤트의 AS 만 있음', (memo, _b, c) => { usage(c, memo, 'ON'); return { OFF: [memo], AS: [{ Event: 'Export', Category: ['Export'], OCGs: [memo] }] }; }],
  ] as Array<[string, Config]>)('쪽 그림에도 꺼 둔 레이어가 찍히지 않는다: %s', async (kind, config) => {
    const bundle = await call('bundle_pdf', { paths: [await layered(`상태 ${kind}.pdf`, config)] });
    expect(await inkBelow(bundle.output_path)).toBe(false);
    expect(bundle.warnings?.join(' ')).toMatch(/꺼 둔 레이어/);
    // 켜진 레이어는 글자째 남는다
    expect((await pdfPageTexts(bundle.output_path))[1]).toContain('SHOWN LAYER');
  }, 60_000);

  it('화면에서 저절로 켜지는 레이어(OFF 목록 + AS 의 ON)는 원본처럼 보인다', async () => {
    const src = await layered('저절로 켜짐.pdf', (memo, _b, c) => { usage(c, memo, 'ON'); return { OFF: [memo], AS: [{ Event: 'View', Category: ['View'], OCGs: [memo] }] }; });
    expect(await inkBelow(src)).toBe(true);
    expect(await inkBelow((await call('bundle_pdf', { paths: [src] })).output_path)).toBe(true);
  }, 60_000);

  it('켜진 레이어가 있으면 숨는 내용(OCMD 의 AllOff·AnyOff·Not)도 그림으로 넣고 알린다', async () => {
    for (const [i, rule] of [{ P: 'AllOff' }, { P: 'AnyOff' }, { VE: 'Not' }].entries()) {
      const src = await layered(`거꾸로 ${i}.pdf`, (memo, base, c) => {
        // 메모 자리(MC0)를 "base 가 꺼졌을 때만 보임"으로 바꾼다
        c.assign(memo, c.obj({ Type: 'OCMD', OCGs: [base], ...('VE' in rule ? { VE: ['Not', base] } : rule) }));
        return { Order: [base] };
      });
      const bundle = await call('bundle_pdf', { paths: [src] });
      expect(bundle.warnings?.join(' ')).toMatch(/꺼 둔 레이어/);
      expect((await pdfPageTexts(bundle.output_path)).join(' ')).not.toContain('HIDDEN');
    }
  }, 60_000);

  it('꺼진 레이어를 쓰는 쪽으로 가는 링크만 있는 쪽(차례)은 글자 그대로 옮긴다', async () => {
    const src = await layered('차례 있는 도면.pdf', OFF);
    const doc = await PDFDocument.load(readFileSync(src));
    const link = (to: number) => ({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 50, 50], Dest: [doc.getPage(to).ref, 'Fit'] });
    doc.getPage(1).node.set(PDFName.of('Annots'), doc.context.obj([link(0)]));
    doc.getPage(0).node.set(PDFName.of('Annots'), doc.context.obj([link(1)]));
    writeFileSync(src, await doc.save());
    const bundle = await call('bundle_pdf', { paths: [src] });
    expect(await inkBelow(bundle.output_path)).toBe(false);
    expect((await pdfPageTexts(bundle.output_path))[1]).toMatch(/VISIBLE BODY 2/);
    // 링크를 따라 옮겨진 원본 쪽이 결과 파일 안에 숨어 남지 않는다
    const out = await PDFDocument.load(readFileSync(bundle.output_path));
    expect(out.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Page'))).toHaveLength(2);
  }, 60_000);

  it('모든 레이어가 켜진 PDF 는 그대로 옮긴다', async () => {
    const src = await layered('켜진 도면.pdf', (memo, base) => ({ Order: [memo, base], OFF: [], ON: [memo, base] }));
    const bundle = await call('bundle_pdf', { paths: [src] });
    expect(bundle.warnings).toBeUndefined();
    expect((await pdfPageTexts(bundle.output_path))[0]).toContain('HIDDEN LAYER');
  }, 60_000);

  it('큰 도면은 쪽 크기에 맞춰 또렷하게 그린다 (A1 한 쪽을 폭 1300px 로 그리면 39dpi 라 치수를 못 읽는다)', async () => {
    const src = await layered('A1 도면.pdf', OFF, [2384, 1684]);
    const bundle = await call('bundle_pdf', { paths: [src] });
    const doc = await PDFDocument.load(readFileSync(bundle.output_path));
    const widths = doc.context.enumerateIndirectObjects().flatMap(([, o]) => {
      const dict = (o as { dict?: { get(k: PDFName): unknown } }).dict;
      return dict?.get(PDFName.of('Subtype')) === PDFName.of('Image') ? [Number(String(dict.get(PDFName.of('Width'))))] : [];
    });
    expect(Math.max(...widths)).toBeGreaterThan(4900);
  }, 60_000);
});

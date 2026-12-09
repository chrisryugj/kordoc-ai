/** 쪽을 옮겨 만든 PDF 의 안전장치 (core/export/pdf-safe): 지운 쪽이 숨은 채 남지 않고, 그대로 옮길 수 없는 객체를 쓰는 쪽만 쪽 그림으로 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFInvalidObject, PDFName, PDFNumber, PDFString, StandardFonts } from 'pdf-lib';
import { call, setupEnv } from './doc-helpers.js';
import { unreadablePages } from '../src/core/export/pdf-safe.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

/** 쪽 나무 밖에 있는 쪽 객체 수 (뷰어엔 안 보이지만 파일 안에 든 쪽) */
const hiddenPages = (doc: PDFDocument): number => {
  const tree = new Set(doc.getPages().map((p) => p.node));
  return doc.context.enumerateIndirectObjects()
    .filter(([, o]) => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Page') && !tree.has(o as never)).length;
};

/** 1쪽 링크는 3쪽으로 가고, 2·3쪽 입력 칸 위젯은 한 필드(/Parent)를 나눠 가진다. 3쪽만 큰 쪽(크기로 가린다) */
async function linked(): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = [doc.addPage([595, 842]), doc.addPage([595, 842]), doc.addPage([700, 990])];
  pages.forEach((p, i) => p.drawText(`PAGE ${i + 1}`, { x: 60, y: 700, size: 30, font }));
  const ctx = doc.context;
  const link = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 50, 200, 80], Dest: [pages[2].ref, 'Fit'] });
  pages[0].node.set(PDFName.of('Annots'), ctx.obj([ctx.register(link)]));
  const field = ctx.obj({ FT: 'Tx', T: PDFString.of('name') });
  const fieldRef = ctx.register(field);
  const kids: unknown[] = [];
  for (const i of [1, 2]) {
    const w = ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [50, 50, 200, 80], Parent: fieldRef, P: pages[i].ref });
    const wRef = ctx.register(w);
    pages[i].node.set(PDFName.of('Annots'), ctx.obj([wRef]));
    kids.push(wRef);
  }
  field.set(PDFName.of('Kids'), ctx.obj(kids as never));
  const path = join(env.work, '링크.pdf');
  writeFileSync(path, await doc.save());
  return path;
}

/** 1쪽 글꼴만 이름에 빈칸이 든 꼴로 바꾼 PDF (pdf-lib 이 그 객체를 읽지 못한다) */
async function unreadable(): Promise<string> {
  const doc = await PDFDocument.create();
  const h = await doc.embedFont(StandardFonts.Helvetica);
  const c = await doc.embedFont(StandardFonts.Courier);
  doc.addPage([595, 842]).drawText('BROKEN', { x: 60, y: 700, size: 30, font: h });
  doc.addPage([595, 842]).drawText('PLAIN', { x: 60, y: 700, size: 30, font: c });
  const raw = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
  const path = join(env.work, '못읽는객체.pdf');
  writeFileSync(path, Buffer.from(raw.replace('/BaseFont /Helvetica', Buffer.from('/BaseFont /G마켓 산스 Bold', 'utf8').toString('latin1')), 'latin1'));
  return path;
}

describe('지운 쪽이 결과 파일 안에 남지 않는다', () => {
  it('링크·입력 칸이 가리킨 지운 쪽을 쪽 조립·쪽 뽑기 결과에 싣지 않는다', async () => {
    const src = await linked();
    const r = await call('pdf_compose', { source: src, outputs: [{ name: '1-2쪽', pages: [{ path: src, page: 1 }, { path: src, page: 2 }] }] });
    const out = await PDFDocument.load(readFileSync(r.outputs[0].output_path));
    expect(out.getPageCount()).toBe(2);
    expect(hiddenPages(out)).toBe(0);
    // 지운 3쪽만의 크기(700x990)가 파일 어디에도 없다
    expect(readFileSync(r.outputs[0].output_path).toString('latin1')).not.toMatch(/\/MediaBox \[\s*0 0 700 990\s*\]/);
    const ex = await call('pdf_extract_pages', { input_path: src, pages: '3', mode: 'exclude', output_path: join(env.out, '3쪽뺌.pdf') });
    const out2 = await PDFDocument.load(readFileSync(ex.output_path));
    expect(out2.getPageCount()).toBe(2);
    expect(hiddenPages(out2)).toBe(0);
  });

  it('남긴 쪽과 그 글은 그대로다', async () => {
    const src = await linked();
    const r = await call('pdf_compose', { source: src, outputs: [{ name: '3쪽만', pages: [{ path: src, page: 3 }] }] });
    const out = await PDFDocument.load(readFileSync(r.outputs[0].output_path));
    expect(out.getPages().map((p) => [p.getWidth(), p.getHeight()])).toEqual([[700, 990]]);
    expect(hiddenPages(out)).toBe(0);
    // 남긴 쪽의 위젯은 그대로 있다(필드 묶음 /Parent 는 떼어도 쪽의 칸 그림은 남는다)
    const annots = out.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    expect(annots.size()).toBe(1);
  });
});

describe('책갈피', () => {
  it('책갈피가 있던 원본에서 쪽을 옮기면 결과 안내에 알린다 (말없이 사라지던 것)', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    doc.addPage([595, 842]);
    const ctx = doc.context;
    const outlines = ctx.obj({ Type: 'Outlines', Count: 1 });
    const outlinesRef = ctx.register(outlines);
    const item = ctx.register(ctx.obj({ Title: PDFString.of('1장'), Parent: outlinesRef, Dest: [page.ref, 'Fit'] }));
    outlines.set(PDFName.of('First'), item);
    outlines.set(PDFName.of('Last'), item);
    doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
    const src = join(env.work, '책갈피.pdf');
    writeFileSync(src, await doc.save());
    const r = await call('pdf_compose', { source: src, outputs: [{ name: '책갈피결과', pages: [{ path: src, page: 2 }, { path: src, page: 1 }] }] });
    expect(r.outputs[0].notice).toMatch(/책갈피는 결과에 옮기지 않았습니다.*1개/);
    // 책갈피 없는 원본은 알리지 않는다
    const plain = await linked();
    const p2 = await call('pdf_compose', { source: plain, outputs: [{ name: '책갈피없음', pages: [{ path: plain, page: 1 }] }] });
    expect(p2.outputs[0].notice ?? '').not.toMatch(/책갈피/);
  });
});

describe('그대로 옮길 수 없는 객체', () => {
  it('그 객체를 쓰는 쪽만 찾는다', async () => {
    const ow = console.warn;
    console.warn = () => {};
    const doc = await PDFDocument.load(readFileSync(await unreadable()), { updateMetadata: false });
    console.warn = ow;
    expect(doc.context.enumerateIndirectObjects().some(([, o]) => o instanceof PDFInvalidObject)).toBe(true);
    expect([...unreadablePages(doc)]).toEqual([0]);
  });

  it('쪽 조립은 그 쪽만 쪽 그림으로 넣고 알린다, 나머지 쪽은 글 그대로 옮긴다', async () => {
    const src = await unreadable();
    const r = await call('pdf_compose', { source: src, outputs: [{ name: '전부', pages: [{ path: src, page: 1 }, { path: src, page: 2 }] }] });
    expect(r.secured).toEqual([src]);
    const out = await PDFDocument.load(readFileSync(r.outputs[0].output_path));
    expect(out.getPageCount()).toBe(2);
    const xobjects = (i: number) => out.getPage(i).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.keys().length ?? 0;
    const fonts = (i: number) => out.getPage(i).node.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict)?.keys().length ?? 0;
    // 1쪽은 그림 한 장, 2쪽은 글꼴째 그대로
    expect(xobjects(0)).toBe(1);
    expect(fonts(1)).toBe(1);
    expect(out.context.enumerateIndirectObjects().some(([, o]) => o instanceof PDFInvalidObject)).toBe(false);
    // 문서를 통째로 다시 쓰는 길(쪽번호)은 그림으로 바꾸지 않는다
    const st = await call('pdf_stamp', { path: src, page_numbers: true, output_path: join(env.out, '쪽번호.pdf') });
    expect(st.warnings).toBeUndefined();
  });

  it('보안 PDF 와 같은 길이라 pdf_open 도 쪽 그림으로 넣을 문서로 알린다', async () => {
    const src = await unreadable();
    const o = await call('pdf_open', { path: src });
    expect(o.secured).toBe(true);
    expect(o.page_count).toBe(2);
  });
});

// PDFNumber 는 링크 Rect 등에 쓰인다(가져다 쓰지 않으면 묶음이 지울 수 있어 이름만 남긴다)
void PDFNumber;

/** 65차: 합본 PDF·합치기·나누기·뽑기·쪽 번호가 책갈피와 전자서명을 잃고도 말이 없었다 (PDF 작업 화면만 책갈피를 알렸다) */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let both: string;
let plain: string;
let unsigned: string;

/** 책갈피·전자서명(가짜 서명값)·빈 서명 칸을 골라 넣은 3쪽 PDF */
async function make(name: string, opt: { outline?: boolean; sign?: boolean; field?: boolean }): Promise<string> {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  const c = d.context;
  for (let i = 0; i < 3; i++) d.addPage([300, 400]).drawText(`PAGE ${i + 1}`, { x: 40, y: 300, size: 20, font: f });
  if (opt.outline) {
    const root = c.nextRef();
    const item = c.nextRef();
    c.assign(item, c.obj({ Title: PDFString.of('Chapter 1'), Parent: root, Dest: [d.getPage(1).ref, 'Fit'] }));
    c.assign(root, c.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
    d.catalog.set(PDFName.of('Outlines'), root);
  }
  if (opt.sign || opt.field) {
    const ap = c.register(c.stream('BT /H 12 Tf 2 5 Td (SIGNED) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 24], Resources: { Font: { H: f.ref } } }));
    const value = opt.sign ? { V: c.register(c.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', ByteRange: [0, 10, 20, 30], Contents: PDFHexString.of('00'.repeat(64)) })) } : {};
    const w = c.register(c.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('sig1'), Rect: [50, 100, 150, 124], F: 4, P: d.getPage(0).ref, AP: { N: ap }, ...value }));
    d.getPage(0).node.set(PDFName.of('Annots'), c.obj([w]));
    d.catalog.set(PDFName.of('AcroForm'), c.obj({ Fields: [w], SigFlags: opt.sign ? 3 : 0 }));
  }
  const path = join(env.work, name);
  // 서명 사전은 실제 서명 PDF 처럼 객체 묶음 밖에 그대로
  writeFileSync(path, await d.save({ useObjectStreams: false }));
  return path;
}

beforeAll(async () => {
  env = setupEnv();
  both = await make('계약서.pdf', { outline: true, sign: true });
  plain = await make('그냥.pdf', {});
  unsigned = await make('서명 전.pdf', { field: true });
});

const BOOKMARK = /책갈피는 결과에 옮기지 않았습니다/;
const SIGN = /전자서명이 .*서명이 풀립니다/;

describe('쪽을 옮긴 PDF 가 잃는 것을 알린다', () => {
  it('합본 PDF: 알림 한 줄에 파일 이름을 모으고 줄마다 그 파일의 알림', async () => {
    const r = await call('bundle_pdf', { paths: [both, plain] });
    const all = r.warnings?.join('\n') ?? '';
    expect(all).toMatch(BOOKMARK);
    expect(all).toMatch(SIGN);
    expect(all).toContain('계약서.pdf');
    expect(all).not.toContain('그냥.pdf');
    const notes = r.file_notes as Array<{ path: string; note: string }>;
    expect(notes.map((n) => n.path)).toEqual([both, both]);
    expect((await call('bundle_pdf', { paths: [plain, unsigned] })).warnings).toBeUndefined();
  });

  it('PDF 합치기·나누기·뽑기', async () => {
    const merged = await call('merge_files', { files: [both, plain], output_path: join(env.out, '합침.pdf'), mode: 'native' });
    const split = await call('split_pdf', { input_path: both, mode: 'each', output_dir: join(env.out, '나눔') });
    const cut = await call('pdf_extract_pages', { input_path: both, pages: '2' });
    for (const note of [merged.warnings?.join(' '), split.notice, cut.notice]) {
      expect(note).toMatch(BOOKMARK);
      expect(note).toMatch(SIGN);
      // 우클릭으로 여러 PDF 를 나누면 알림이 한 줄에 모인다: 어느 파일인지 적혀야 한다
      expect(note).toContain('계약서.pdf');
    }
    expect((await call('split_pdf', { input_path: plain, mode: 'each', output_dir: join(env.out, '나눔2') })).notice).toBeUndefined();
  });

  it('쪽 번호는 문서를 그대로 다시 써서 책갈피는 남고 서명만 풀린다', async () => {
    const r = await call('pdf_stamp', { path: both, page_numbers: true });
    expect(r.warnings?.join(' ')).toMatch(SIGN);
    expect(r.warnings?.join(' ')).not.toMatch(BOOKMARK);
    const back = await PDFDocument.load((await import('node:fs')).readFileSync(r.output_path));
    expect(back.catalog.get(PDFName.of('Outlines'))).toBeTruthy();
  });

  it('PDF 작업 화면도 서명을 알린다', async () => {
    const r = await call('pdf_compose', { source: both, outputs: [{ name: '정리', pages: [{ path: both, page: 1 }, { path: plain, page: 1 }] }, { name: '다른 것', pages: [{ path: plain, page: 1 }] }] });
    expect(r.outputs[0].notice).toMatch(BOOKMARK);
    expect(r.outputs[0].notice).toMatch(SIGN);
    expect(r.outputs[1].notice).toBeUndefined();
  });
});

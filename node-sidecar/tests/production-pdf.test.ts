import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { expect, it, vi } from 'vitest';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendNotification: vi.fn(), sendProgress: vi.fn() }));

async function make(path: string, widths: number[], link: boolean | 'unresolved' = false) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  for (const w of widths) doc.addPage([w, 800]);
  if (link) {
    const dest = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 100, 100], Dest: link === 'unresolved' ? 'Missing' : [doc.getPage(1).ref, 'Fit'] });
    doc.getPage(0).node.addAnnot(doc.context.register(dest));
  }
  const bytes = await doc.save({ useObjectStreams: false });
  writeFileSync(path, bytes);
  utimesSync(path, 1736780000, 1736780000);
  return bytes.byteLength;
}

it('원본을 크기와 수정 시각이 같은 판으로 바꾸면 PDF와 그림 저장을 모두 멈춘다', async () => {
  const { work, out } = setupEnv();
  const path = join(work, '보고.pdf');
  const size = await make(path, [501, 502, 503]);
  const src = await call('pdf_open', { path });
  const pages = [1, 3].map((page) => ({ path, page, sha256: src.sha256 }));
  expect(await make(path, [601, 602, 603])).toBe(size);
  await expect(call('pdf_compose', { outputs: [{ pages }], output_dir: out })).rejects.toThrow(/바뀌었습니다/);
  await expect(call('pdf_to_images', { source: path, items: pages, output_dir: out })).rejects.toThrow(/바뀌었습니다/);
  // 바뀐 판을 다시 넣으면 그 쪽은 저장할 수 있다
  const again = await call('pdf_open', { path });
  const r = await call('pdf_compose', { outputs: [{ pages: [{ path: again.source, page: 1, sha256: again.sha256 }] }], output_dir: out });
  expect((await PDFDocument.load(readFileSync(r.outputs[0].output_path))).getPage(0).getWidth()).toBe(601);
});

it('엔진이 원본을 기억하지 못해도 화면의 지문으로 검사한다', async () => {
  const { work, out } = setupEnv();
  const path = join(work, '원본.pdf');
  await make(path, [501, 502, 503]);
  const original = await call('pdf_open', { path });
  const fresh = join(work, '새 엔진.pdf');
  const pages = [1, 3].map((page) => ({ path: fresh, page, sha256: original.sha256 }));
  await make(fresh, [499, 501, 502, 503]);
  await expect(call('pdf_compose', { outputs: [{ pages }], output_dir: out })).rejects.toThrow(/바뀌었습니다/);
  await make(fresh, [501, 502, 503]);
  expect((await call('pdf_compose', { outputs: [{ pages }], output_dir: out })).outputs[0].page_count).toBe(2);
});

it('합본 두 건을 동시에 같은 이름으로 저장하면 두 결과가 모두 남는다', async () => {
  const { work, out } = setupEnv();
  const paths = ['첫쪽', '가', '나'].map((n) => join(work, n + '.pdf'));
  await Promise.all(paths.map((p, i) => make(p, [500 + i])));
  const save = (p: string) => call('bundle_pdf', { paths: [paths[0], p], output_path: join(out, '합본.pdf') });
  const results = await Promise.all(paths.slice(1).map(save));
  expect(new Set(results.map((r) => r.output_path)).size).toBe(2);
  for (const [i, result] of results.entries()) {
    expect((await PDFDocument.load(readFileSync(result.output_path))).getPage(1).getWidth()).toBe(501 + i);
  }
});

it('가리키는 곳을 알 수 없는 링크가 있어도 합본에서 본문이 빠지지 않는다', async () => {
  const { work, out } = setupEnv();
  const paths = ['가', '나'].map((n) => join(work, n + '.pdf'));
  await make(paths[0], [500], 'unresolved');
  await make(paths[1], [501]);
  const result = await call('bundle_pdf', { paths, output_path: join(out, '링크.pdf') });
  expect(result.page_count).toBe(2);
});

it('합본에서도 원본마다 목차가 가리키는 둘째 쪽을 보존한다', async () => {
  const { work, out } = setupEnv();
  const paths = ['가', '나'].map((n) => join(work, n + '.pdf'));
  for (const path of paths) await make(path, [500, 510], true);
  const result = await call('bundle_pdf', { paths, output_path: join(out, '목차.pdf') });
  const doc = await PDFDocument.load(readFileSync(result.output_path));
  for (const i of [0, 2]) {
    const link = doc.getPage(i).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of('Dest'), PDFArray);
    expect(link.get(0)).toEqual(doc.getPage(i + 1).ref);
  }
});

/** 97차 5회: 앱이 방금 새로 만든 결과를 저장 창에서 같은 이름으로 다시 낼 때(PDF로 저장 → 고침 → 같은 이름으로 다시 저장)
 *  앱이 만든 앞 결과가 `.bak` 으로 남고 "덮어쓰기 전 파일을 남겼습니다" 가 떴다. 4회차의 백업 규칙이 덮어쓴 판만 "앱이 쓴 판"으로 적고
 *  처음 새로 만든 판은 적지 않아서다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { PDFDocument } from 'pdf-lib';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let pdfs: string[];
let form: string;
beforeAll(async () => {
  env = setupEnv();
  pdfs = ['가', '나'].map((n) => join(env.work, `${n}.pdf`));
  for (const p of pdfs) {
    const doc = await PDFDocument.create();
    doc.addPage([500, 800]);
    writeFileSync(p, await doc.save());
  }
  form = join(env.work, '신청서.hwpx');
  writeFileSync(form, Buffer.from(await markdownToHwpx('# 가온시 서식\n\n| 구분 | 내용 |\n| --- | --- |\n| 성명 | |\n| 부서 | |\n')));
});

describe('앱이 새로 만든 결과를 같은 이름으로 다시 저장', () => {
  it('합본 PDF: 백업을 만들지 않는다', async () => {
    const out = join(env.out, '합본.pdf');
    const first = await call('bundle_pdf', { paths: pdfs, output_path: out, overwrite: false });
    expect(first.output_path).toBe(out);
    const again = await call('bundle_pdf', { paths: [pdfs[0]], output_path: out, overwrite: true });
    expect(again.backup_path).toBeUndefined();
    expect(existsSync(`${out}.bak`)).toBe(false);
  }, 60_000);

  it('서식 채우기: 백업을 만들지 않는다', async () => {
    const out = join(env.out, '신청서_채움.hwpx');
    const first = await call('form_fill', { input_path: form, values: { 성명: '박누리' }, output_path: out, overwrite: false });
    expect(first.output_path).toBe(out);
    const again = await call('form_fill', { input_path: form, values: { 성명: '박누리', 부서: '총무과' }, output_path: out, overwrite: true });
    expect(again.backup_path).toBeUndefined();
    expect(existsSync(`${out}.bak`)).toBe(false);
  }, 60_000);

  it('다른 이름으로 저장(write_file): 백업을 만들지 않는다', async () => {
    const out = join(env.out, '사본.hwpx');
    await call('write_file', { path: out, data_b64: Buffer.from('PK첫 저장').toString('base64') });
    const again = await call('write_file', { path: out, data_b64: Buffer.from('PK둘째 저장').toString('base64'), overwrite: true });
    expect(again.backup_path).toBeUndefined();
    expect(existsSync(`${out}.bak`)).toBe(false);
  });

  it('그 뒤 다른 프로그램이 고친 판은 백업한다 (그대로)', async () => {
    const out = join(env.out, '합본2.pdf');
    await call('bundle_pdf', { paths: pdfs, output_path: out });
    writeFileSync(out, '%PDF-다른 프로그램에서 고친 판');
    const again = await call('bundle_pdf', { paths: pdfs, output_path: out, overwrite: true });
    expect(again.backup_path).toBe(`${out}.bak`);
  }, 60_000);
});

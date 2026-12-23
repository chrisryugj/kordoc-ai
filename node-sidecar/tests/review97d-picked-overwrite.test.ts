/** 97차(4회): 저장 창에서 고른 있는 파일을 덮는 저장(PDF로 저장·합본 PDF·서식 채우기)도 편집기 저장과 같은 규칙을 거친다.
 *  overwrite 면 있는 파일을 그대로 바꿔 넣어 앱이 쓴 적 없는 파일의 앞 판이 백업 없이 사라졌고, 읽기 전용 파일은 덮이지는 않았지만
 *  폴더 권한 문장("이 위치에 접근할 권한이 없습니다. 다른 폴더를 고르거나…")으로 알렸다.
 *  PDF로 저장(export_pdf)은 합본과 같은 savePdf 를 쓴다(브라우저가 있어야 해 여기서는 합본으로 본다) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { PDFDocument } from 'pdf-lib';
import { call, setupEnv } from './doc-helpers.js';
import { READ_ONLY } from '../src/core/files/io.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

/** 관리자(root)는 읽기 전용 파일도 쓸 수 있어 권한 확인이 늘 통과한다 */
const canDeny = process.platform !== 'win32' && process.getuid?.() !== 0;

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

describe('합본 PDF: 저장 창에서 고른 있는 파일', () => {
  it('앱이 쓴 적 없는 파일을 덮으면 앞 판을 .bak 으로 남기고, 앱이 쓴 판을 다시 덮을 때는 남기지 않는다', async () => {
    const out = join(env.out, '합본.pdf');
    writeFileSync(out, '%PDF-지난달 합본');
    const r = await call('bundle_pdf', { paths: pdfs, output_path: out, overwrite: true });
    expect(r.output_path).toBe(out);
    expect(r.backup_path).toBe(`${out}.bak`);
    expect(readFileSync(`${out}.bak`, 'utf-8')).toBe('%PDF-지난달 합본');
    const again = await call('bundle_pdf', { paths: pdfs, output_path: out, overwrite: true });
    expect(again.backup_path).toBeUndefined();
  }, 60_000);

  it.skipIf(!canDeny)('읽기 전용 파일은 덮지 않고 할 일을 알린다', async () => {
    const out = join(env.out, '잠근 합본.pdf');
    writeFileSync(out, '%PDF-결재 끝난 합본');
    chmodSync(out, 0o444);
    try {
      await expect(call('bundle_pdf', { paths: pdfs, output_path: out, overwrite: true })).rejects.toThrow(READ_ONLY);
      expect(readFileSync(out, 'utf-8')).toBe('%PDF-결재 끝난 합본');
      expect(existsSync(`${out}.bak`)).toBe(false);
    } finally {
      chmodSync(out, 0o644);
    }
  }, 60_000);
});

describe('서식 채우기: 저장 창에서 고른 있는 파일', () => {
  it('앱이 쓴 적 없는 파일을 덮으면 앞 판을 .bak 으로 남긴다', async () => {
    const out = join(env.out, '신청서_채움.hwpx');
    writeFileSync(out, 'PK다른 사람이 채운 신청서');
    const r = await call('form_fill', { input_path: form, values: { 성명: '박누리' }, output_path: out, overwrite: true });
    expect(r.output_path).toBe(out);
    expect(r.backup_path).toBe(`${out}.bak`);
    expect(readFileSync(`${out}.bak`, 'utf-8')).toBe('PK다른 사람이 채운 신청서');
    const again = await call('form_fill', { input_path: form, values: { 성명: '박누리', 부서: '총무과' }, output_path: out, overwrite: true });
    expect(again.backup_path).toBeUndefined();
  }, 60_000);

  it.skipIf(!canDeny)('읽기 전용 파일은 덮지 않고 할 일을 알린다', async () => {
    const out = join(env.out, '잠근 신청서.hwpx');
    writeFileSync(out, 'PK결재 끝난 신청서');
    chmodSync(out, 0o444);
    try {
      await expect(call('form_fill', { input_path: form, values: { 성명: '박누리' }, output_path: out, overwrite: true })).rejects.toThrow(READ_ONLY);
      expect(readFileSync(out, 'utf-8')).toBe('PK결재 끝난 신청서');
    } finally {
      chmodSync(out, 0o644);
    }
  }, 60_000);
});

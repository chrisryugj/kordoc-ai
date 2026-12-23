/** 97차 6회: "앱이 쓴 판" 기록(editor-written.json, 최근 500개)에 5회차부터 새로 만든 결과(PDF로 저장·합본 PDF·서식 채우기·
 *  다른 이름으로 저장)도 적는다. 여러 파일 화면에서 저장 폴더를 정해 PDF 로 바꾸면 파일마다 한 줄씩 들어가, 600개를 바꾸면
 *  그 전에 편집기로 저장하던 문서의 기록이 밀려났다: 그 문서를 다시 저장하면 앱이 쓴 판인데 날짜 붙은 `.bak` 이 하나 더 생기고
 *  "덮어쓰기 전 파일을 남겼습니다" 가 떴다. 새로 만든 결과의 기록은 따로 둔다(results-written.json) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { call, sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let doc: string;
let pdf: string;
const HWPX = sample('2-결재전점검_연습.hwpx');
const b64 = () => readFileSync(HWPX).toString('base64');
beforeAll(async () => {
  env = setupEnv();
  doc = join(env.work, '보고.hwpx');
  copyFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx'), doc);
  pdf = join(env.work, '한쪽.pdf');
  const d = await PDFDocument.create();
  d.addPage([200, 200]);
  writeFileSync(pdf, await d.save());
});
const baks = () => readdirSync(env.work).filter((n) => n.startsWith('보고.hwpx') && n.endsWith('.bak'));

describe('앱이 쓴 판 기록', () => {
  it('저장 폴더를 정한 일괄 PDF 결과 600개가 편집기 저장의 기록을 밀어내지 않는다', async () => {
    // 편집기로 두 번 저장: 처음에만 원본을 백업한다
    expect((await call('editor_write', { path: doc, data_b64: b64(), overwrite: true })).backup_path).toBe(`${doc}.bak`);
    expect((await call('editor_write', { path: doc, data_b64: b64(), overwrite: true })).backup_path).toBeUndefined();
    // 여러 파일 화면이 저장 폴더를 정해 파일마다 output_path 로 부른다(runners.ts). PDF 를 만드는 길은 같고(savePdf) 시험은 브라우저 없이 합본 PDF 로
    for (let i = 0; i < 600; i++) {
      const r = await call<{ output_path: string }>('bundle_pdf', { paths: [pdf], output_path: join(env.out, `문서-${i}.pdf`) });
      if (i === 0) expect(existsSync(r.output_path)).toBe(true);
    }
    const again = await call('editor_write', { path: doc, data_b64: b64(), overwrite: true });
    expect(again.backup_path).toBeUndefined();
    expect(baks()).toEqual(['보고.hwpx.bak']);
  }, 300_000);

  it('새로 만든 결과를 같은 이름으로 다시 저장할 때 백업하지 않는 것은 그대로다', async () => {
    const out = join(env.out, '문서-599.pdf');
    const r = await call('bundle_pdf', { paths: [pdf, pdf], output_path: out, overwrite: true });
    expect(r.backup_path).toBeUndefined();
    // 덮어쓴 뒤 한 번 더
    expect((await call('bundle_pdf', { paths: [pdf], output_path: out, overwrite: true })).backup_path).toBeUndefined();
    expect(existsSync(`${out}.bak`)).toBe(false);
  }, 60_000);
});

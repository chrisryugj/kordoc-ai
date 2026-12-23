/** 97차 5회: pdf_compose 의 overwrite 는 있는 파일을 백업 없이 그대로 바꿔 넣었다. 화면·작업 도구·MCP 는 이 값을 보내지 않지만
 *  RPC 로는 열려 있다: 다른 덮어쓰기 저장(PDF로 저장·합본 PDF·서식 채우기)과 같이 overwriteBacked 를 거친다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { call, setupEnv } from './doc-helpers.js';
import { READ_ONLY } from '../src/core/files/io.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const canDeny = process.platform !== 'win32' && process.getuid?.() !== 0;
let env: ReturnType<typeof setupEnv>;
let src: string;
beforeAll(async () => {
  env = setupEnv();
  src = join(env.work, '원본.pdf');
  const doc = await PDFDocument.create();
  doc.addPage([500, 800]); doc.addPage([500, 800]);
  writeFileSync(src, await doc.save());
});
const compose = (out: string, page = 1) => call('pdf_compose', { source: src, overwrite: true, outputs: [{ output_path: out, pages: [{ path: src, page }] }] });

describe('pdf_compose overwrite', () => {
  it('앱이 쓴 적 없는 파일을 덮으면 앞 판을 .bak 으로 남기고, 앱이 쓴 판을 다시 덮을 때는 남기지 않는다', async () => {
    const out = join(env.out, '정리본.pdf');
    writeFileSync(out, '%PDF-지난주에 받은 정리본');
    const r = await compose(out);
    expect(r.outputs[0]).toMatchObject({ output_path: out, backup_path: `${out}.bak` });
    expect(readFileSync(`${out}.bak`, 'utf-8')).toBe('%PDF-지난주에 받은 정리본');
    expect(readFileSync(out).subarray(0, 5).toString()).toBe('%PDF-');
    const again = await compose(out, 2);
    expect(again.outputs[0].backup_path).toBeUndefined();
  }, 60_000);

  it.skipIf(!canDeny)('읽기 전용 파일은 덮지 않고 할 일을 알린다', async () => {
    const out = join(env.out, '잠근 정리본.pdf');
    writeFileSync(out, '%PDF-결재 끝난 정리본');
    chmodSync(out, 0o444);
    try {
      await expect(compose(out)).rejects.toThrow(READ_ONLY);
      expect(readFileSync(out, 'utf-8')).toBe('%PDF-결재 끝난 정리본');
      expect(existsSync(`${out}.bak`)).toBe(false);
    } finally {
      chmodSync(out, 0o644);
    }
  }, 60_000);
});

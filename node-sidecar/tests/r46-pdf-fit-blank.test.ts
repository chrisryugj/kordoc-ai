/** 46차: "A4로 맞추기"(fit_a4)는 원본 쪽을 embedPages 로 넣는데, 내용(/Contents)이 없는 쪽(빈 쪽)은 pdf-lib 이
 *  "Can't embed page with missing Contents" 로 거절한다. PDF 작업 화면이 "빈 쪽"으로 만든 쪽이 바로 이런 쪽이라,
 *  빈 쪽을 넣어 저장한 PDF 를 다시 넣고 A4로 맞추면 저장이 영어 오류로 실패한다 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { scratchEnv } from './review46-env.js';
import type { RpcRouter } from '../src/rpc/router.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof scratchEnv>;
let A: string;
let router: RpcRouter;
async function call<T = any>(method: string, params: Record<string, unknown>): Promise<T> {
  const r = await router.dispatch(method, params, 1);
  if (r.error) throw new Error(r.error.message);
  return r.result as T;
}
beforeAll(async () => {
  env = scratchEnv('fit-blank');
  const { RpcRouter } = await import('../src/rpc/router.js');
  const { registerAllMethods } = await import('../src/rpc/methods/index.js');
  router = new RpcRouter();
  registerAllMethods(router);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText('A1', { x: 60, y: 700, size: 40, font });
  A = join(env.work, '가.pdf');
  writeFileSync(A, await doc.save());
});

describe('A4로 맞추기 + 빈 쪽', () => {
  it('R46-P5 이 화면에서 빈 쪽을 넣어 저장한 PDF 를 다시 넣고 A4로 맞춰 저장', async () => {
    // 1) 화면에서 "빈 쪽"을 넣고 저장 (엔진은 빈 쪽을 내용 없이 addPage)
    const first = await call('pdf_compose', { source: A, output_dir: env.out, outputs: [{ name: '빈쪽포함', pages: [{ path: A, page: 1 }, { blank: { width: 595.28, height: 841.89 } }] }] });
    const saved = first.outputs[0].output_path as string;
    expect((await PDFDocument.load(readFileSync(saved))).getPage(1).node.Contents()).toBeUndefined();
    // 2) 그 PDF 를 다시 넣고 A4로 맞추기
    const again = await call('pdf_compose', { source: saved, output_dir: env.out, fit_a4: true, outputs: [{ name: 'A4', pages: [{ path: saved, page: 1 }, { path: saved, page: 2 }] }] }).catch((e: Error) => e);
    if (again instanceof Error) console.log('화면에 가는 오류:', again.message);
    expect(again).not.toBeInstanceOf(Error);
    expect((again as { outputs: Array<{ page_count: number }> }).outputs[0].page_count).toBe(2);
  });
});

/** 46차: 영수증 표의 "외부 AI로 적요 제안"(ReceiptEditor.tsx aiSuggest)은 receipt_read(ai:true)를 다시 불러,
 *  이미 읽은 영수증을 처음부터 다시 연다(그림은 OCR 을 다시 돈다). 적요 한 줄을 받으려고 읽기를 통째로 되풀이한다 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { join } from 'node:path';
import { copyFileSync } from 'node:fs';
import { RECEIPTS, scratchEnv } from './review46-env.js';
import { ocrModelsReady } from '../src/core/system/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock('../src/core/converter/index.js', async (orig) => {
  const m = await orig<Record<string, (...a: unknown[]) => unknown>>();
  return { ...m, parseBytes: (...a: unknown[]) => { calls.n++; return m.parseBytes(...a); } };
});
// 외부 AI 는 부르지 않는다: 설정이 된 것처럼만 하고 답은 가짜
vi.mock('../src/infra/llm/index.js', async (orig) => ({
  ...(await orig<object>()),
  aiConfigured: () => true,
  ask: async () => ({ text: JSON.stringify({ receipts: [{ i: 0, purpose: '인쇄물 제작' }] }), redacted: 0 }),
}));

import { receiptRead } from '../src/core/receipt/read.js';

let img: string;
beforeAll(() => {
  const env = scratchEnv('ai-reread');
  img = join(env.work, '영수증.png');
  copyFileSync(join(RECEIPTS, 'simple.png'), img);
});

describe('AI 적요 제안', () => {
  it.skipIf(!ocrModelsReady())('R46-R9 이미 읽은 영수증에 적요만 받을 때 OCR 을 다시 돌지 않아야 한다', async () => {
    const first = await receiptRead({ paths: [img] }, new AbortController().signal);
    expect(first.receipts[0].ok).toBe(true);
    const before = calls.n;
    const t0 = Date.now();
    // 화면이 하는 그대로: 같은 경로로 receipt_read 를 ai:true 로 다시
    const again = await receiptRead({ paths: [img], ai: true }, new AbortController().signal);
    expect(again.receipts[0].purpose.value).toBe('인쇄물 제작');
    expect(calls.n - before).toBe(0);
  }, 120_000);
});

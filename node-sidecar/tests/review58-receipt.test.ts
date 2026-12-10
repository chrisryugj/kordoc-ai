/** 58차 리뷰 M3: 영수증 AI 적요가 맥락 크기를 보지 않고 영수증 전부(장마다 40줄)를 한 번에 보냈다.
 *  작은 내부 모델(8K)에서는 서버가 앞부분을 잘라 버리거나 실패했다 → 다른 AI 기능처럼 contextCharBudget 안에서 묶음으로 나눠 보낸다 */

import { describe, it, expect, vi } from 'vitest';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp-dirs.js';

const llm = vi.hoisted(() => ({ budget: 1500, sent: [] as string[], fail: -1 }));
vi.mock('../src/infra/llm/index.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/llm/index.js')>()),
  aiConfigured: () => true,
  contextCharBudget: async () => llm.budget,
  ask: async (o: { messages: Array<{ content: string }> }) => {
    const content = o.messages[0].content;
    llm.sent.push(content);
    if (llm.sent.length - 1 === llm.fail) throw new Error('서버가 답하지 않았습니다');
    const { receipts } = JSON.parse(content) as { receipts: Array<{ i: number; items: string[] }> };
    return { text: JSON.stringify({ receipts: receipts.map((r) => ({ i: r.i, purpose: `도서 구입 ${r.i}`, names: r.items })) }), redacted: 0 };
  },
}));
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const dir = tempDir('kordoc-r58-receipt-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });
const { receiptRead } = await import('../src/core/receipt/read.js');
const { budgetCost } = await import('../src/infra/llm/index.js');

const PDF = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'receipts', 'e-receipt.pdf');
/** 같은 영수증 n장 (읽기 캐시가 경로마다라 사본으로) */
function copies(n: number, tag: string): string[] {
  return Array.from({ length: n }, (_, i) => {
    const p = join(dir, `${tag}-${i}.pdf`);
    copyFileSync(PDF, p);
    return p;
  });
}

describe('영수증 AI 적요: 맥락 크기에 맞춘 묶음', () => {
  it('영수증 30장을 맥락 1,500자 모델에 한 번에 보내지 않고 묶음마다 맥락 안으로, 모두 AI 적요를 받는다', async () => {
    llm.sent = [];
    llm.fail = -1;
    const r = await receiptRead({ paths: copies(30, 'a'), ai: true }, new AbortController().signal);
    expect(r.receipts.filter((x) => x.ok).length).toBe(30);
    expect(llm.sent.length).toBeGreaterThan(1);
    for (const c of llm.sent) expect(budgetCost(c)).toBeLessThanOrEqual(llm.budget);
    expect(r.ai_used).toBe(true);
    expect(r.receipts.every((x, i) => x.purpose.value === `도서 구입 ${i}` && x.purpose.source === 'AI 제안')).toBe(true);
    expect(r.warnings).toEqual([]);
  }, 120_000);
  it('한 묶음이 실패해도 나머지 묶음의 적요는 쓰고, 일부만 못 했다고 알린다', async () => {
    llm.sent = [];
    llm.fail = 1;
    const r = await receiptRead({ paths: copies(12, 'b'), ai: true }, new AbortController().signal);
    expect(llm.sent.length).toBeGreaterThan(1);
    expect(r.ai_used).toBe(true);
    const ai = r.receipts.filter((x) => x.purpose.source === 'AI 제안').length;
    expect(ai).toBeGreaterThan(0);
    expect(ai).toBeLessThan(12);
    expect(r.warnings.join(' ')).toMatch(/일부 영수증은 AI가 적요를 정리하지 못해/);
  }, 120_000);
});

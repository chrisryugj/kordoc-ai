/** 57차 리뷰 L11: AI 초안의 지시·메모는 길이 상한이 없어, 모델 창을 넘는 글을 그대로 보냈고 모델의 영어 오류
 *  ("context size is too small")가 화면에 떴다. 보내기 전에 상한을 알리고, 모델 오류도 한국어로 */

import { describe, it, expect, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

const llm = vi.hoisted(() => ({ budget: 5000, asked: 0 }));
vi.mock('../src/infra/llm/index.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/llm/index.js')>()),
  contextCharBudget: async () => llm.budget,
  ask: async () => { llm.asked++; throw new Error('The context size is too small to generate a response for the given input'); },
}));

const dir = tempDir('kordoc-r57-draftlen-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });
const { draftDocument } = await import('../src/core/ai/draft.js');
const { toAiError } = await import('../src/core/errors.js');

const signal = new AbortController().signal;
/** 글자 n개 (끝이 빈칸이 아니게: 지시는 앞뒤 빈칸을 떼고 잰다) */
const memo = (n: number) => `${'가온시 민원 처리 개선 회의 메모 '.repeat(Math.ceil(n / 18)).slice(0, n - 1)}끝`;

describe('AI 초안 지시·메모 길이', () => {
  it('모델 창에 들지 않는 메모는 보내지 않고, 넣을 수 있는 글자 수를 한국어로 알린다', async () => {
    llm.asked = 0;
    await expect(draftDocument({ instruction: memo(8000), kind: 'memo', org: false }, signal)).rejects.toThrow(/지시·메모가 너무 깁니다\(8,000자\)\. 지금 AI에는 [\d,]+자까지/);
    expect(llm.asked).toBe(0);
  });

  it('창이 넉넉해도 2만 자를 넘는 지시는 참고 문서로 넣게 한다', async () => {
    llm.budget = 150_000;
    llm.asked = 0;
    await expect(draftDocument({ instruction: memo(20_001), org: false }, signal)).rejects.toThrow(/너무 깁니다\(20,001자\)\. 지금 AI에는 20,000자까지/);
    expect(llm.asked).toBe(0);
  });

  it('모델이 창이 모자란다고 거절하면 한국어 할 일로 바꾼다', () => {
    for (const raw of ['The context size is too small to generate a response', '400 the request exceeds the available context size, try increasing it', "This model's maximum context length is 8192 tokens", '400 {"error":{"code":"context_length_exceeded"}}', 'prompt is too long: 210000 tokens > 200000 maximum']) {
      expect((toAiError(new Error(raw)) as Error).message).toMatch(/AI 모델이 한 번에 받을 수 있는 글 길이를 넘었습니다/);
    }
  });
});

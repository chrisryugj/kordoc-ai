/** 63차 리뷰: AI 공급자 응답 받기 (사고 글 거름망·답 상한) */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startFakeOpenAi, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { ANSWER_TOO_LONG, ask } from '../src/infra/llm/index.js';
import { createThinkFilter } from '../src/infra/llm/types.js';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r63-llm-');
const signal = () => new AbortController().signal;
let fake: FakeServer;
let reply = '';

beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: () => reply });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' }, timeout_ms: 5000 }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

describe('M4: 사고 글 거름망', () => {
  it('새 조각만 본다: 닫지 않은 <think> 뒤 3자씩 10만 조각도 1초 안, 숨긴 글자 수를 센다', () => {
    const f = createThinkFilter();
    const t = performance.now();
    let out = f.push('앞 글 <think>');
    for (let i = 0; i < 100_000; i++) out += f.push('생각중');
    out += f.flush();
    expect(performance.now() - t).toBeLessThan(1_000);
    expect(out).toBe('앞 글 ');
    expect(f.hidden).toBe('<think>'.length + 300_000);
  });

  it('여러 사고 덩이, 닫는 태그 뒤 빈칸이 다음 조각으로 이어져도, 태그 같은 글은 보인다', () => {
    const f = createThinkFilter();
    const chunks = ['가<think>하나</think>', '  ', '\n나<thi', 'nk>둘</think', '>다 </b> <i>라</i> <thin'];
    const out = chunks.map((c) => f.push(c)).join('') + f.flush();
    expect(out).toBe('가나다 </b> <i>라</i> <thin');
  });

  it('숨긴 사고 글도 답 상한에 센다: 닫지 않은 <think> 뒤 6만 자면 끊고 알린다', async () => {
    reply = `<think>${'생'.repeat(60_000)}`;
    await expect(ask({ messages: [{ role: 'user', content: '안녕' }], maxTokens: 100, signal: signal(), stream: false })).rejects.toThrow(ANSWER_TOO_LONG);
  });

  it('상한 안의 사고 글은 그대로 거르고 답만 준다', async () => {
    reply = `<think>${'생'.repeat(1_000)}</think>\n\n서울입니다.`;
    const r = await ask({ messages: [{ role: 'user', content: '안녕' }], maxTokens: 100, signal: signal(), stream: false });
    expect(r.text).toBe('서울입니다.');
  });
});

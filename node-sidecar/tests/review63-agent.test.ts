/** 63차 리뷰: 편집기 AI·작업 AI 한 차례 (ai_agent_step) */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startFakeOpenAi, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { agentStep, type AgentEvent } from '../src/core/ai/agent-step.js';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r63-agent-');
const signal = () => new AbortController().signal;

let fake: FakeServer;
let reply: (b: ChatBody) => string = () => '';

beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b) => reply(b) });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

const tools = [{ name: 'find_text', description: '글 찾기', inputSchema: { type: 'object', properties: { find: { type: 'string' } }, required: ['find'] } }];
const events: AgentEvent[] = [{ role: 'user', text: '문서에서 낱말을 찾아 줘' }];

describe('M2: 한 차례 도구 호출 상한', () => {
  it('3,000개를 부르면 앞 25개만 넘기고 나머지는 dropped 로 센다', async () => {
    const calls = Array.from({ length: 3000 }, (_, i) => ({ tool: 'find_text', args: { find: `낱말${i}` } }));
    reply = () => JSON.stringify({ say: '찾겠습니다', calls });
    const r = await agentStep({ system: '역할', tools, events }, signal());
    expect(r.calls).toHaveLength(25);
    expect(r.calls[24].input).toEqual({ find: '낱말24' });
    expect(r.dropped).toBe(2975);
  });

  it('상한 안이면 dropped 가 없다', async () => {
    reply = () => JSON.stringify({ say: '찾겠습니다', calls: [{ tool: 'find_text', args: { find: '가' } }] });
    const r = await agentStep({ system: '역할', tools, events }, signal());
    expect(r.calls).toHaveLength(1);
    expect(r.dropped).toBeUndefined();
  });
});

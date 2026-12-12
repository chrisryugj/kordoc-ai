/** 63차 리뷰: 편집기 AI·작업 AI 한 차례 (ai_agent_step) */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startFakeOpenAi, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { agentStep, fitMessages, type AgentEvent } from '../src/core/ai/agent-step.js';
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

describe('M3: 지난 차례 도구 인자가 맥락을 넘길 때', () => {
  // 칸 채우기 400칸 (칸마다 40자 안팎)
  const cells = Array.from({ length: 400 }, (_, i) => ({ row: Math.floor(i / 4) + 1, col: i % 4, text: `${i}번 칸에 넣을 값 ` + '가'.repeat(25) }));
  const history: AgentEvent[] = [
    { role: 'user', text: '표를 명부대로 채워 줘', context: '문서 맥락 '.repeat(200) },
    { role: 'assistant', text: '채우겠습니다', calls: [{ id: 'a', name: 'fill_cells', input: { table: '0.3.0', cells } }] },
    { role: 'tool', results: [{ id: 'a', name: 'fill_cells', output: '400칸을 채웠습니다.' }] },
  ];
  const sizeOf = (ms: Array<{ content: string }>) => ms.reduce((s, m) => s + m.content.length, 0);

  it('맥락 상한 안으로: 긴 인자는 몇 개였는지만 남기고 짧은 인자(표 자리)는 그대로', () => {
    for (const budget of [8_000, 20_000]) {
      const msgs = fitMessages(history, budget);
      expect(sizeOf(msgs)).toBeLessThanOrEqual(budget);
      expect(JSON.parse(msgs[1].content)).toEqual({ say: '채우겠습니다', calls: [{ tool: 'fill_cells', args: { table: '0.3.0', cells: '(400개, 길어서 줄임)' } }] });
    }
    // 문서 문맥(요청 글)은 줄이지 않는다
    expect(fitMessages(history, 8_000)[0].content).toContain('요청: 표를 명부대로 채워 줘');
  });

  it('맥락에 들어가면 인자를 그대로 싣는다', () => {
    const msgs = fitMessages(history, 150_000);
    expect(JSON.parse(msgs[1].content).calls[0].args.cells).toHaveLength(400);
  });
});

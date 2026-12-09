/** 편집기 AI 한 차례 (core/ai/agent-step.ts) — 지시문에 도구 목록·답 형식, 답 JSON {say, calls} 에서 글과 호출 (가짜 OpenAI 호환 서버) */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { join } from 'node:path';
import { startFakeOpenAi, lastUser, systemOf, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { agentStep, fitMessages } from '../src/core/ai/agent-step.js';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-agent-');
const signal = () => new AbortController().signal;
let fake: FakeServer;
let reply: (b: ChatBody, n: number) => string = () => '';

beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b, n) => reply(b, n) });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

const tools = [
  { name: 'replace_text', description: '글 바꾸기', inputSchema: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' }, all: { type: 'boolean' } }, required: ['find', 'replace'] } },
  { name: 'read_document', description: '문서 읽기', inputSchema: { type: 'object', properties: { from: { type: 'integer' } } } },
];

describe('agentStep', () => {
  it('지시문에 도구 목록·답 형식, 사용자 차례에 문서 문맥, 답에서 글과 호출', async () => {
    let body: ChatBody | undefined;
    reply = (b) => { body = b; return JSON.stringify({ say: '고치겠습니다', calls: [{ tool: 'replace_text', args: { find: '가', replace: '나' } }] }); };
    const r = await agentStep({ system: '편집기 지시', tools, events: [{ role: 'user', text: '가를 나로', context: '문서: 가' }] }, signal());
    expect(r.text).toBe('고치겠습니다');
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatchObject({ name: 'replace_text', input: { find: '가', replace: '나' } });
    expect(r.calls[0].inputError).toBeUndefined();
    const sys = systemOf(body!);
    expect(sys).toContain('편집기 지시');
    expect(sys).toContain('- replace_text: 글 바꾸기');
    expect(sys).toContain('"calls"');
    expect(lastUser(body!)).toContain('문서: 가');
    expect(lastUser(body!)).toContain('요청: 가를 나로');
  });

  it('앞 차례의 호출과 도구 결과를 대화에 싣는다', async () => {
    let user = '';
    reply = (b) => { user = lastUser(b); return JSON.stringify({ say: '끝', calls: [] }); };
    const r = await agentStep({
      system: '',
      tools,
      events: [
        { role: 'user', text: '읽어 줘' },
        { role: 'assistant', text: '', calls: [{ id: 'c1', name: 'read_document', input: {} }] },
        { role: 'tool', results: [{ id: 'c1', name: 'read_document', output: '본문', isError: false }] },
      ],
    }, signal());
    expect(user).toContain('도구 결과:');
    expect(user).toContain('### read_document');
    expect(user).toContain('본문');
    expect(r).toMatchObject({ text: '끝', calls: [] });
  });

  it('모르는 도구·빠진 인자·형이 틀린 인자는 호출 대신 오류로 돌려 모델이 고치게 한다', async () => {
    reply = () => JSON.stringify({ say: '', calls: [{ tool: 'format_disk', args: {} }, { tool: 'replace_text', args: { find: '가' } }, { tool: 'read_document', args: { from: 'x' } }] });
    const r = await agentStep({ system: '', tools, events: [{ role: 'user', text: '해 줘' }] }, signal());
    expect(r.calls.map((c) => c.inputError ?? '')).toEqual([
      expect.stringContaining('없습니다'), expect.stringContaining('replace'), expect.stringContaining('integer'),
    ]);
  });

  it('JSON 이 아닌 답은 도구 없이 글로 끝낸다', async () => {
    reply = () => '그건 할 수 없습니다.';
    const r = await agentStep({ system: '', tools, events: [{ role: 'user', text: '해 줘' }] }, signal());
    expect(r).toMatchObject({ text: '그건 할 수 없습니다.', calls: [] });
  });

  it('문단 자리 표기 "[0.3]" 로 시작하는 말은 배열이 아니라 글이다 (말이 사라지고 "끝났습니다" 만 뜨던 것)', async () => {
    reply = () => '[0.3] 문단의 "추진 일정"을 "추진 계획"으로 바꿀까요?';
    const r = await agentStep({ system: '', tools, events: [{ role: 'user', text: '해 줘' }] }, signal());
    expect(r).toMatchObject({ text: '[0.3] 문단의 "추진 일정"을 "추진 계획"으로 바꿀까요?', calls: [] });
  });
});

describe('fitMessages', () => {
  const read = (id: string, n: number) => [
    { role: 'assistant' as const, text: '', calls: [{ id, name: 'read_document', input: {} }] },
    { role: 'tool' as const, results: [{ id, name: 'read_document', output: '가'.repeat(n) }] },
  ];

  it('맥락이 넉넉하면 그대로', () => {
    const msgs = fitMessages([{ role: 'user', text: '읽어 줘' }, ...read('a', 5_000)], 400_000);
    expect(msgs).toHaveLength(3);
    expect(msgs[2].content.length).toBeGreaterThan(5_000);
  });

  it('맥락이 짧으면 결과 한 건을 줄이고, 그래도 넘치면 오래된 결과부터 걷어 낸다 (최근 결과는 둔다)', () => {
    const events = [{ role: 'user' as const, text: '세 번 읽어' }, ...read('a', 9_000), ...read('b', 9_000), ...read('c', 9_000)];
    const msgs = fitMessages(events, 7_000);
    expect(msgs).toHaveLength(events.length);
    expect(msgs.reduce((n, m) => n + m.content.length, 0)).toBeLessThanOrEqual(7_000);
    expect(msgs[2].content).toContain('길어서 뺐습니다');
    expect(msgs[6].content).toContain('가가가');
    expect(msgs[0].content).toBe('세 번 읽어');
  });
});

describe('agentStep: 형식이 깨진 답', () => {
  const BROKEN = '{"say": "고치겠습니다", "calls": [{"tool": "replace_text", "args": {"find": "가';
  const one = { system: '', tools, events: [{ role: 'user' as const, text: '가를 나로' }] };

  it('JSON 을 쓰다 끊긴 답은 한 번 다시 받는다', async () => {
    let n = 0;
    let second = '';
    reply = (b) => {
      if (n++ === 0) return BROKEN;
      second = lastUser(b);
      return JSON.stringify({ say: '고쳤습니다', calls: [{ tool: 'replace_text', args: { find: '가', replace: '나' } }] });
    };
    const r = await agentStep(one, signal());
    expect(n).toBe(2);
    expect(second).toContain('JSON 형식이 깨져');
    expect(r.text).toBe('고쳤습니다');
    expect(r.calls).toHaveLength(1);
  });

  it('다시 받아도 깨져 있으면 깨진 글을 내보이지 않고 알린다', async () => {
    reply = () => BROKEN;
    await expect(agentStep(one, signal())).rejects.toThrow(/형식이 깨져 읽지 못했습니다/);
  });
});

describe('지시문 길이 셈 (budgetCost)', () => {
  it('영문·기호는 한국어 한 자보다 적게 센다: 편집기 지시문이 맥락을 모르는 8K 로컬 서버에 들어간다', async () => {
    const { budgetCost } = await import('../src/infra/llm/index.js');
    expect(budgetCost('가나다')).toBe(3);
    expect(budgetCost('{"a":1}')).toBe(3);
    const { createHwpSkill } = await import('../../src/lib/hwp-agent/tools.js');
    const { systemText } = await import('../src/core/ai/agent-step.js');
    const { skill } = createHwpSkill({ bridge: {} as never });
    const cost = budgetCost(systemText(skill.systemPrompt, skill.tools));
    expect(cost).toBeLessThan(Math.floor((8192 - 2048) * 1.2) - 2_000);
    expect(cost).toBeGreaterThan(Math.floor((4096 - 2048) * 1.2));
  });
});

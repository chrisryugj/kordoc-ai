/** 97차 k29: 편집기·작업 AI 대화가 길어지면 8K 모델에서 그 대화의 모든 요청이 맥락 초과(400)로 실패했다.
 *  맥락에 맞추기(fitMessages)가 도구 결과·호출 인자·문서 문맥만 줄이고 지난 차례의 요청·답 글은 그대로 실어,
 *  요청 12번(차례마다 2,500자)이면 3만 자가 나갔다. 화면에는 "문서가 … 깁니다. 문서를 나눠 넣거나 쪽 범위를 줄이고" 가 떴다(문서 탓이 아니다).
 *  지금 요청 하나가 창을 넘을 때도 같은 문장이었다 */

import { describe, it, expect, vi } from 'vitest';

let asked: Array<{ messages: Array<{ role: string; content: string }> }> = [];
let budget = 7_372; // 8K 모델: (8192 - 2048) × 1.2
vi.mock('../src/infra/llm/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/llm/index.js')>()),
  contextCharBudget: async (o: { reserveTokens?: number } = {}) => (o.reserveTokens === 0 ? budget + 2_458 : budget),
  ask: async (o: { messages: Array<{ role: string; content: string }> }) => { asked.push(o); return { text: '{"say": "끝", "calls": []}', redacted: 0, restore: (a: string) => a }; },
}));

const { agentStep, fitMessages } = await import('../src/core/ai/agent-step.js');
type Events = Parameters<typeof fitMessages>[0];

const tools = [{ name: 'rewrite_paragraph', description: '문단 고쳐 쓰기', inputSchema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['id', 'text'] } }];
/** 요청·호출·결과·답으로 된 한 차례 */
const turn = (n: number): Events => [
  { role: 'user', text: `${n}번째 요청: ${'셋째 문단의 문장을 공문서 문체로 다듬어 주세요. '.repeat(8)}` },
  { role: 'assistant', text: '', calls: [{ id: `c${n}`, name: 'rewrite_paragraph', input: { id: '0.3', text: '다듬은 문장입니다.' } }] },
  { role: 'tool', results: [{ id: `c${n}`, name: 'rewrite_paragraph', output: '{"id":"0.3"}' }] },
  { role: 'assistant', text: `${n}번째 요청대로 ${'문단을 다듬었습니다. '.repeat(10)}`, calls: [] },
];
const chars = (m: Array<{ content: string }>) => m.reduce((n, x) => n + x.content.length, 0);

describe('97차 k29: 긴 대화는 오래된 차례부터 빼고 보낸다', () => {
  const events: Events = [...Array.from({ length: 30 }, (_, i) => turn(i + 1)).flat(), { role: 'user', text: '마지막 요청: 제목을 굵게 해 줘' }];

  it('fitMessages: 맥락 안으로 줄이고, 지금 요청은 남기고, 뺐다고 적는다', () => {
    const msgs = fitMessages(events, 3_000);
    expect(chars(msgs)).toBeLessThanOrEqual(3_000);
    expect(msgs[0].role).toBe('user');
    expect(msgs.at(-1)!.content).toContain('마지막 요청: 제목을 굵게 해 줘');
    expect(msgs[0].content).toMatch(/앞선 대화 \d+차례는 길어서 뺐습니다/);
    // 차례가 번갈아 온다 (같은 역할이 잇달아 오면 거절하는 서버가 있다)
    expect(msgs.every((m, i) => i === 0 || m.role !== msgs[i - 1].role || m.role === 'user')).toBe(true);
  });

  it('맥락에 드는 대화는 그대로 둔다', () => {
    const few = [...turn(1), { role: 'user' as const, text: '마지막 요청' }];
    expect(fitMessages(few, 3_000)).toHaveLength(few.length);
    expect(fitMessages(few, 3_000)[0].content).not.toMatch(/길어서 뺐습니다/);
  });

  it('ai_agent_step: 30차례 대화 뒤의 요청도 8K 모델 맥락 안으로 보낸다', async () => {
    asked = [];
    const r = await agentStep({ system: '당신은 한글 문서 편집을 돕습니다.', tools, events }, new AbortController().signal);
    expect(r.text).toBe('끝');
    expect(chars(asked[0].messages)).toBeLessThanOrEqual(budget);
    expect(asked[0].messages.at(-1)!.content).toContain('마지막 요청');
  });
});

describe('97차 k29: 지금 요청 하나가 창을 넘으면 보내기 전에 할 일을 알린다', () => {
  it('요청 글이 너무 길다고 알린다 (문서 탓으로 알리지 않는다)', async () => {
    asked = [];
    const long = '이 내용을 문서에 넣어 주세요. 민원 처리 절차와 예산 집행 기준입니다. '.repeat(400);
    await expect(agentStep({ system: '당신은 한글 문서 편집을 돕습니다.', tools, events: [{ role: 'user', text: long }] }, new AbortController().signal))
      .rejects.toThrow(/요청 글이 너무 깁니다.*줄여 쓰거나.*파일로/);
    expect(asked).toHaveLength(0);
  });
});

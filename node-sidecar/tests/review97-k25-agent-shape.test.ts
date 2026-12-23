/** 97차 k25: 편집기·작업 AI 한 차례 답이 {say, calls} 틀 없이 호출만이거나 다른 열쇠의 글이면, 한 일 없이 "끝났습니다." 로 끝났다.
 *  {"tool": "rewrite_paragraph", "args": {...}} (호출 하나만)는 calls 가 없어 호출이 버려지고 할 말도 비어, 화면이 "끝났습니다." 를 그렸다.
 *  [{"tool": …}] (호출 배열만)는 JSON 글이 그대로 대화창에 떴고, {"answer": "…"} 는 답이 사라졌다 */

import { describe, it, expect, vi } from 'vitest';

let answer = '';
vi.mock('../src/infra/llm/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/llm/index.js')>()),
  contextCharBudget: async () => 100_000,
  ask: async () => ({ text: answer, redacted: 0, restore: (a: string) => a }),
}));

const { agentStep } = await import('../src/core/ai/agent-step.js');

const str = { type: 'string' };
const tools = [
  { name: 'rewrite_paragraph', description: '문단 고쳐 쓰기', inputSchema: { type: 'object', properties: { at: str, text: str }, required: ['at', 'text'] } },
  { name: 'read_document', description: '읽기', inputSchema: { type: 'object', properties: { from: { type: 'integer' } } } },
];
const call = { tool: 'rewrite_paragraph', args: { at: '0.3', text: '새 글' } };
const step = (a: unknown) => {
  answer = typeof a === 'string' ? a : JSON.stringify(a);
  return agentStep({ system: '', tools, events: [{ role: 'user', text: '셋째 문단 고쳐 줘' }] }, new AbortController().signal);
};
const names = (r: Awaited<ReturnType<typeof step>>) => r.calls.map((c) => [c.name, c.input]);

describe('97차 k25: 틀 없이 호출만 낸 답도 호출로 읽는다', () => {
  it('호출 하나만 ({"tool", "args"})', async () => {
    expect(names(await step(call))).toEqual([['rewrite_paragraph', { at: '0.3', text: '새 글' }]]);
  });

  it('호출 배열만 ([{"tool", "args"}, …])', async () => {
    const r = await step([{ tool: 'read_document', args: {} }, call]);
    expect(names(r)).toEqual([['read_document', {}], ['rewrite_paragraph', { at: '0.3', text: '새 글' }]]);
    expect(r.text).toBe('');
  });

  it('숫자 배열로 읽히는 말("[0.3] 문단을 바꿀까요?")은 종전대로 한 말이다', async () => {
    const r = await step('[0.3] 문단의 제목을 바꿀까요?');
    expect(r).toMatchObject({ text: '[0.3] 문단의 제목을 바꿀까요?', calls: [] });
  });
});

describe('97차 k25: say·calls 가 둘 다 없는 덩이는 말없이 끝내지 않는다', () => {
  it('다른 열쇠에 든 글 하나({"answer": "…"})는 할 말로 본다', async () => {
    expect(await step({ answer: '문서 제목은 계획서입니다.' })).toMatchObject({ text: '문서 제목은 계획서입니다.', calls: [] });
  });

  it('읽을 것이 없는 덩이({})는 형식 오류로 알린다', async () => {
    await expect(step({})).rejects.toThrow(/형식이 깨져/);
    await expect(step({ result: { ok: true } })).rejects.toThrow(/형식이 깨져/);
  });

  it('틀을 지킨 답은 그대로: 할 말 없이 끝난 답은 빈 말', async () => {
    expect(await step({ say: '', calls: [] })).toMatchObject({ text: '', calls: [] });
    expect(await step({ say: '끝났습니다', calls: null })).toMatchObject({ text: '끝났습니다', calls: [] });
  });
});

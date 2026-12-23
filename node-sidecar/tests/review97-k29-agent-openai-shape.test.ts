/** 97차 k29: 편집기·작업 AI 한 차례 답이 OpenAI 함수 호출 꼴이면 호출이 실행되지 않았다 (내부 모델 서버의 함수 호출 모델이 내는 꼴).
 *  {"content": "고치겠습니다", "tool_calls": [{"type": "function", "function": {"name", "arguments": "{…}"}}]} 와 calls 를 JSON 글로 준 답은
 *  "고치겠습니다" 만 뜨고 고친 것 없이 끝났고, {"name": "rewrite_paragraph", "arguments": {…}} 와 <tool_call>…</tool_call> 은
 *  도구 이름 "rewrite_paragraph" 가 할 말로 떴다. 따옴표 없는 열쇠·홑따옴표로 쓴 답({say: …})은 그 글이 대화창에 그대로 떴다 */

import { describe, it, expect, vi } from 'vitest';

let answers: string[] = [];
let asked = 0;
vi.mock('../src/infra/llm/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/llm/index.js')>()),
  contextCharBudget: async () => 100_000,
  ask: async () => ({ text: answers[Math.min(asked++, answers.length - 1)], redacted: 0, restore: (a: string) => a }),
}));

const { agentStep } = await import('../src/core/ai/agent-step.js');

const str = { type: 'string' };
const tools = [
  { name: 'rewrite_paragraph', description: '문단 고쳐 쓰기', inputSchema: { type: 'object', properties: { at: str, text: str }, required: ['at', 'text'] } },
  { name: 'read_document', description: '읽기', inputSchema: { type: 'object', properties: { from: { type: 'integer' } } } },
];
const args = { at: '0.3', text: '새 글' };
const J = JSON.stringify;
const fn = { type: 'function', function: { name: 'rewrite_paragraph', arguments: J(args) } };
const step = (...a: string[]) => {
  answers = a;
  asked = 0;
  return agentStep({ system: '', tools, events: [{ role: 'user', text: '셋째 문단 고쳐 줘' }] }, new AbortController().signal);
};
const names = (r: Awaited<ReturnType<typeof step>>) => r.calls.map((c) => [c.name, c.input, c.inputError]);
const ONE = [['rewrite_paragraph', args, undefined]];

describe('97차 k29: OpenAI 함수 호출 꼴의 답도 호출로 읽는다', () => {
  it.each([
    ['tool_calls 열쇠 (할 말은 content)', J({ content: '고치겠습니다', tool_calls: [{ id: 'call_1', ...fn }] }), '고치겠습니다'],
    ['say + tool_calls', J({ say: '고치겠습니다', tool_calls: [fn] }), '고치겠습니다'],
    ['calls 가 JSON 글', J({ say: '고치겠습니다', calls: J([{ tool: 'rewrite_paragraph', args }]) }), '고치겠습니다'],
    ['{"name", "arguments"}', J({ name: 'rewrite_paragraph', arguments: args }), ''],
    ['{"name", "arguments": "JSON 글"}', J({ name: 'rewrite_paragraph', arguments: J(args) }), ''],
    ['calls 안의 {"name", "arguments"}', J({ say: '고치겠습니다', calls: [{ name: 'rewrite_paragraph', arguments: args }] }), '고치겠습니다'],
    ['<tool_call> 꼬리표', `<tool_call>\n${J({ name: 'rewrite_paragraph', arguments: args })}\n</tool_call>`, ''],
  ])('%s', async (_name, text, say) => {
    const r = await step(text);
    expect(names(r)).toEqual(ONE);
    expect(r.text).toBe(say);
    expect(asked).toBe(1);
  });

  it('<tool_call> 이 둘이면 호출도 둘', async () => {
    const r = await step(`<tool_call>${J({ name: 'read_document', arguments: {} })}</tool_call>\n<tool_call>${J({ name: 'rewrite_paragraph', arguments: args })}</tool_call>`);
    expect(r.calls.map((c) => c.name)).toEqual(['read_document', 'rewrite_paragraph']);
  });

  it('이름만 있는 객체({"name": "홍길동"})는 호출이 아니다', async () => {
    expect(await step(J({ name: '홍길동' }))).toMatchObject({ text: '홍길동', calls: [] });
  });

  it('인자가 객체로 읽히지 않으면 실행하지 않고 인자 오류로 돌려준다', async () => {
    const r = await step(J({ name: 'rewrite_paragraph', arguments: '{"at": "0.3", "text": ' }));
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatchObject({ name: 'rewrite_paragraph', input: {} });
    expect(r.calls[0].inputError).toMatch(/객체여야/);
  });
});

describe('97차 k29: 깨진 JSON 은 문서를 바꾸지 않고 다시 받거나 다시 시도를 알린다', () => {
  const good = J({ say: '고치겠습니다', calls: [{ tool: 'rewrite_paragraph', args }] });
  it.each([
    ['따옴표 없는 열쇠', '{say: "고치겠습니다", calls: [{tool: "rewrite_paragraph", args: {at: "0.3", text: "새 글"}}]}'],
    ['홑따옴표', "{'say': '고치겠습니다', 'calls': [{'tool': 'rewrite_paragraph', 'args': {'at': '0.3', 'text': '새 글'}}]}"],
    ['끝이 잘림', '{"say": "고치겠습니다", "calls": [{"tool": "rewrite_paragraph", "args": {"at": "0.3", "text": "새 글이 여기서'],
    ['둘째 호출에서 잘림', `{"say": "고치겠습니다", "calls": [{"tool": "rewrite_paragraph", "args": ${J(args)}}, {"tool": "rewrite_paragraph", "args": {"at": "0.4", "text": "끊`],
  ])('%s', async (_name, broken) => {
    // 다시 받은 답이 멀쩡하면 그대로 한다
    expect(names(await step(broken, good))).toEqual(ONE);
    expect(asked).toBe(2);
    // 다시 받아도 깨졌으면 호출 없이 다시 시도를 알린다
    await expect(step(broken)).rejects.toThrow(/형식이 깨져 읽지 못했습니다\. 다시 시도/);
  });

  it('끝 쉼표는 종전대로 읽는다', async () => {
    const r = await step('{"say": "고치겠습니다", "calls": [{"tool": "rewrite_paragraph", "args": {"at": "0.3", "text": "새 글",}},],}');
    expect(names(r)).toEqual(ONE);
    expect(asked).toBe(1);
  });
});

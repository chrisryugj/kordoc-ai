/** 97차 k29: 편집기·작업 AI 의 틀 없는 호출 받기가 글 사이에 낀 호출 꼴까지 호출로 읽어 실행했다.
 *  "방금 다음 호출을 했습니다: {"tool": "rewrite_paragraph", "args": {…}} 다시 할까요?" 처럼 앞서 한 호출이나 문서의 JSON 예시를 옮겨 적은 답에서
 *  그 호출이 한 번 더 실행되고 할 말은 사라졌다. 길이 한도에서 끊긴 호출 배열([{…}, {… 끊김)은 첫 호출만 실행되고 나머지는 말없이 버려졌다.
 *  틀 없는 호출은 답 전체가 그 JSON 한 덩이(울타리 포함)일 때만 호출이다 */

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
const call = { tool: 'rewrite_paragraph', args: { at: '0.3', text: '새 글' } };
const J = JSON.stringify;
const step = (...a: string[]) => {
  answers = a;
  asked = 0;
  return agentStep({ system: '', tools, events: [{ role: 'user', text: '방금 뭐 했어?' }] }, new AbortController().signal);
};
const names = (r: Awaited<ReturnType<typeof step>>) => r.calls.map((c) => [c.name, c.input]);

describe('97차 k29: 글 사이에 낀 호출 꼴은 실행하지 않는다', () => {
  const quoted = [
    ['글 + 호출', `방금 다음 호출을 했습니다.\n\n${J(call)}\n\n다시 할까요?`],
    ['글 + 울타리 속 호출', `문서의 예시는 다음과 같습니다.\n\n\`\`\`json\n${J(call)}\n\`\`\``],
    ['글 + 호출 배열', `문서 3쪽의 JSON 예시: ${J([call])} 입니다.`],
  ];
  it.each(quoted)('%s: 다시 받아 틀을 지킨 답대로 한다', async (_name, text) => {
    const r = await step(text, J({ say: '방금 셋째 문단을 고쳤습니다.', calls: [] }));
    expect(asked).toBe(2);
    expect(r).toMatchObject({ text: '방금 셋째 문단을 고쳤습니다.', calls: [] });
  });

  it.each(quoted)('%s: 다시 받아도 같은 꼴이면 실행하지 않고 그 글을 보인다', async (_name, text) => {
    const r = await step(text);
    expect(r.calls).toEqual([]);
    expect(r.text).toBe(text);
  });

  it('길이 한도에서 끊긴 호출 배열은 첫 호출만 실행하지 않고 다시 받는다', async () => {
    const cut = `[${J(call)}, {"tool": "rewrite_paragraph", "args": {"at": "0.4", "text": "끊`;
    const r = await step(cut, J({ say: '', calls: [call, { tool: 'rewrite_paragraph', args: { at: '0.4', text: '둘째' } }] }));
    expect(asked).toBe(2);
    expect(names(r)).toEqual([['rewrite_paragraph', { at: '0.3', text: '새 글' }], ['rewrite_paragraph', { at: '0.4', text: '둘째' }]]);
  });
});

describe('97차 k29: 답 전체가 호출 한 덩이면 종전대로 호출이다', () => {
  it.each([
    ['호출 하나', J(call)],
    ['호출 배열', J([call])],
    ['울타리로 감싼 호출', `\`\`\`json\n${J(call)}\n\`\`\``],
  ])('%s', async (_name, text) => {
    const r = await step(text);
    expect(asked).toBe(1);
    expect(names(r)).toEqual([['rewrite_paragraph', { at: '0.3', text: '새 글' }]]);
  });

  it('틀을 지킨 답은 앞에 글이 붙어도 종전대로 읽는다', async () => {
    const r = await step(`[확인] 고치겠습니다. ${J({ say: '고칩니다', calls: [call] })}`);
    expect(asked).toBe(1);
    expect(names(r)).toEqual([['rewrite_paragraph', { at: '0.3', text: '새 글' }]]);
  });
});

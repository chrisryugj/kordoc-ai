import { it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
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
const cases: Record<string, string[]> = {
  '글 + 호출 인용': [`방금 다음 호출을 했습니다.\n\n${J(call)}\n\n다시 할까요?`],
  '글 + 울타리 인용': [`문서의 예시는 다음과 같습니다.\n\n\`\`\`json\n${J(call)}\n\`\`\``],
  '글 + 호출 배열 인용': [`문서 3쪽의 JSON 예시: ${J([call])} 입니다.`],
  'tool_calls': [J({ content: '고치겠습니다', tool_calls: [{ id: 'x', type: 'function', function: { name: 'rewrite_paragraph', arguments: J(call.args) } }] })],
  'say+tool_calls': [J({ say: '고치겠습니다', tool_calls: [{ type: 'function', function: { name: 'rewrite_paragraph', arguments: J(call.args) } }] })],
  'calls 가 글': [J({ say: '고치겠습니다', calls: J([call]) })],
  'name+arguments': [J({ name: 'rewrite_paragraph', arguments: call.args })],
  'name+arguments 글': [J({ name: 'rewrite_paragraph', arguments: J(call.args) })],
  'calls 안 name+arguments': [J({ say: '고치겠습니다', calls: [{ name: 'rewrite_paragraph', arguments: call.args }] })],
  'tool_call 꼬리표': [`<tool_call>\n${J({ name: 'rewrite_paragraph', arguments: call.args })}\n</tool_call>`],
  '끝 쉼표': [`{"say": "고치겠습니다", "calls": [{"tool": "rewrite_paragraph", "args": {"at": "0.3", "text": "새 글",}},],}`],
  '따옴표 없는 열쇠': [`{say: "고치겠습니다", calls: [{tool: "rewrite_paragraph", args: {at: "0.3", text: "새 글"}}]}`],
  '홑따옴표': [`{'say': '고치겠습니다', 'calls': [{'tool': 'rewrite_paragraph', 'args': {'at': '0.3', 'text': '새 글'}}]}`],
  '끝이 잘림': [`{"say": "고치겠습니다", "calls": [{"tool": "rewrite_paragraph", "args": {"at": "0.3", "text": "새 글이 여기서`],
  '둘째 호출에서 잘림': [`{"say": "고치겠습니다", "calls": [{"tool": "rewrite_paragraph", "args": {"at": "0.3", "text": "새 글"}}, {"tool": "rewrite_paragraph", "args": {"at": "0.4", "text": "끊`],
  '틀 없는 배열이 잘림': [`[{"tool": "rewrite_paragraph", "args": {"at": "0.3", "text": "새 글"}}, {"tool": "rewrite_paragraph", "args": {"at": "0.4", "text": "끊`],
};
it('probe', async () => {
  const out: string[] = [];
  for (const [k, v] of Object.entries(cases)) {
    answers = v; asked = 0;
    try {
      const r = await agentStep({ system: '', tools, events: [{ role: 'user', text: '셋째 문단 고쳐 줘' }] }, new AbortController().signal);
      out.push(`${k} | 물음 ${asked}번 | 말 ${J(r.text.slice(0, 80))} | 호출 ${J(r.calls.map((c) => [c.name, c.input, c.inputError ?? '']))}`);
    } catch (e) { out.push(`${k} | 물음 ${asked}번 | 오류 ${(e as Error).message}`); }
  }
  writeFileSync('/private/tmp/claude-501/s/237148772161/scratchpad/k29/probe.txt', out.join('\n'));
});

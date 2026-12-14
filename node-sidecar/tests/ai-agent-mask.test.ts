/** 편집기 AI 의 가린 값 되돌리기 — 글로 한 답도 되돌리고, 개인정보를 가리라는 차례엔 모델이 ● 로 쓴 도구 인자를 그대로 둔다 */

import { describe, it, expect, vi } from 'vitest';

const masked = '010-●●●●-5678';
const original = '010-1234-5678';
let answer = '';

vi.mock('../src/infra/llm/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/llm/index.js')>()),
  contextCharBudget: async () => 100_000,
  ask: async () => ({ text: answer, redacted: 1, restore: (a: string) => a.split(masked).join(original) }),
}));

const { agentStep } = await import('../src/core/ai/agent-step.js');
const { maskTable, restoreWith } = await import('../src/infra/llm/index.js');

const tools = [{ name: 'rewrite_paragraph', description: '문단 고쳐 쓰기', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }];
const step = (text: string) => agentStep({ system: '', tools, events: [{ role: 'user', text }] }, new AbortController().signal);
type Events = Parameters<typeof agentStep>[0]['events'];
const str = { type: 'string' };
const more = [
  ...tools,
  { name: 'replace_text', description: '바꾸기', inputSchema: { type: 'object', properties: { find: str, replace: str }, required: ['find', 'replace'] } },
  { name: 'find_text', description: '찾기', inputSchema: { type: 'object', properties: { text: str }, required: ['text'] } },
  { name: 'redact_personal_info', description: '가리기', inputSchema: { type: 'object', properties: { path: str, keep: { type: 'array' } }, required: ['path'] } },
  { name: 'fill_cells', description: '칸 채우기', inputSchema: { type: 'object', properties: { table: str, cells: { type: 'array' } }, required: ['table', 'cells'] } },
];
const run = (events: Events) => agentStep({ system: '', tools: more, events }, new AbortController().signal);
const said = (text: string): Events[number] => ({ role: 'assistant', text, calls: [] });

describe('편집기 AI 가린 값', () => {
  it('JSON 이 아닌 그냥 한 말도 되돌린다', async () => {
    answer = `담당자 연락처는 ${masked} 입니다.`;
    expect((await step('연락처 알려 줘')).text).toBe(`담당자 연락처는 ${original} 입니다.`);
  });

  it('보통 차례는 도구 인자를 되돌리고, 개인정보를 가리라는 차례는 모델이 쓴 ● 를 그대로 둔다', async () => {
    answer = JSON.stringify({ say: '고쳤습니다', calls: [{ tool: 'rewrite_paragraph', args: { text: `문의 ${masked}` } }] });
    expect((await step('문장을 다듬어 줘')).calls[0].input).toEqual({ text: `문의 ${original}` });
    expect((await step('전화번호는 가려 줘')).calls[0].input).toEqual({ text: `문의 ${masked}` });
    // "가리키는" 처럼 가리기가 아닌 말이나 개인정보와 상관없는 말은 종전대로 되돌린다
    expect((await step('이 표가 가리키는 내용을 정리해 줘')).calls[0].input).toEqual({ text: `문의 ${original}` });
    // 쪽 번호 숨기기·"가려져 안 보인다"(입음꼴)도 개인정보를 가리라는 말이 아니다: 다듬은 문단의 연락처를 되돌린다
    expect((await step('쪽 번호 숨겨 줘')).calls[0].input).toEqual({ text: `문의 ${original}` });
    expect((await step('주소 칸 글자가 가려져 안 보이니 칸을 넓혀 줘')).calls[0].input).toEqual({ text: `문의 ${original}` });
    // "가려져 있으니·숨겨져 있어"(문서 상태)도 가리라는 말이 아니다: 사용자가 다시 적으라는 번호가 ● 로 들어가던 것
    expect((await step('담당자 연락처 칸이 가려져 있으니 다시 적어 줘')).calls[0].input).toEqual({ text: `문의 ${original}` });
    expect((await step('전화번호가 숨겨져 있어서 원래대로 보여 줘')).calls[0].input).toEqual({ text: `문의 ${original}` });
    // 번호 갈래·시키는 꼴(가려지게·가려진 채로)은 가리라는 말이다
    for (const ask of ['핸드폰 번호 가려 줘', '사업자등록번호 가려 줘', '주민번호가 가려지게 해 줘', '연락처가 가려진 채로 보내 줘']) {
      expect((await step(ask)).calls[0].input, ask).toEqual({ text: `문의 ${masked}` });
    }
  });

  it('가리라는 요청 뒤에 루프가 넣은 되묻는 글·이어 시키는 말이 와도 가리는 차례다 (마지막 사용자 글만 보면 원래 번호로 되돌아갔다)', async () => {
    answer = JSON.stringify({ say: '가렸습니다', calls: [{ tool: 'rewrite_paragraph', args: { text: `문의 ${masked}` } }] });
    const first: Events = [{ role: 'user', text: '전화번호는 가려 줘' }, said('●로 바꿨습니다')];
    // 루프가 넣은 글(auto)은 요청이 아니다
    expect((await run([...first, { role: 'user', text: '문서를 바꾸는 도구를 실제로 부르지 않았습니다. 도구를 불러 고치세요.', auto: true }])).calls[0].input).toEqual({ text: `문의 ${masked}` });
    // 앞 요청을 이어받는 말
    expect((await run([...first, { role: 'user', text: '아래 표도 똑같이 해 줘' }])).calls[0].input).toEqual({ text: `문의 ${masked}` });
    expect((await run([...first, { role: 'user', text: '2쪽도 해 줘' }, said('했습니다'), { role: 'user', text: '부록도 마찬가지로' }])).calls[0].input).toEqual({ text: `문의 ${masked}` });
    // 새 요청이면 종전대로 되돌린다 (가린 꼴이 문서에 들어가지 않게)
    expect((await run([...first, { role: 'user', text: '담당자 연락처를 맨 아래 문단에 적어 줘' }])).calls[0].input).toEqual({ text: `문의 ${original}` });
    // 이어받는 말이어도 앞 요청이 가리기가 아니면 되돌린다
    expect((await run([{ role: 'user', text: '문장을 다듬어 줘' }, said('다듬었습니다'), { role: 'user', text: '아래 표도 똑같이 해 줘' }])).calls[0].input).toEqual({ text: `문의 ${original}` });
  });

  it('가리는 차례에도 찾을 글·남길 글·읽기 도구 인자는 되돌린다 (문서에는 원래 번호가 있어 가린 꼴로는 못 찾는다)', async () => {
    const ask1: Events = [{ role: 'user', text: '담당자 전화는 남기고 나머지 전화번호를 가려 줘' }];
    const call = async (tool: string, args: unknown) => {
      answer = JSON.stringify({ say: '', calls: [{ tool, args }] });
      return (await run(ask1)).calls[0].input;
    };
    expect(await call('replace_text', { find: masked, replace: masked })).toEqual({ find: original, replace: masked });
    expect(await call('find_text', { text: masked })).toEqual({ text: original });
    expect(await call('redact_personal_info', { path: '/tmp/a.hwpx', keep: [masked] })).toEqual({ path: '/tmp/a.hwpx', keep: [original] });
    expect(await call('fill_cells', { table: 't1', cells: [{ row: 0, col: 1, text: masked }] })).toEqual({ table: 't1', cells: [{ row: 0, col: 1, text: masked }] });
  });

  it('고쳐 쓰기: 가려서 써 달라는 지시면 모델이 쓴 ● 를 되돌리지 않는다 (가려 달라던 번호가 그대로 문서에 들어갔다)', async () => {
    const { rewriteText } = await import('../src/core/ai/rewrite.js');
    const go = (instruction: string) => rewriteText({ text: `문의는 ${original} 로 주십시오.`, mode: 'custom', instruction }, new AbortController().signal);
    answer = `문의는 ${masked} 로 주시기 바랍니다.`;
    expect((await go('연락처는 가려서 다시 써 줘')).text).toBe(`문의는 ${masked} 로 주시기 바랍니다.`);
    expect((await go('공손하게 다시 써 줘')).text).toBe(`문의는 ${original} 로 주시기 바랍니다.`);
  });

  it('작업 에이전트 write_document 본문(markdown)도 가리는 차례면 모델이 쓴 ● 를 둔다 (가려서 다시 쓴 보고서에 원래 번호가 들어갔다)', async () => {
    const write = { name: 'write_document', description: '새 문서', inputSchema: { type: 'object', properties: { markdown: str, preset: str }, required: ['markdown', 'preset'] } };
    answer = JSON.stringify({ say: '가렸습니다', calls: [{ tool: 'write_document', args: { markdown: `# 보고\n문의 ${masked}`, preset: 'report' } }] });
    const go = (text: string) => agentStep({ system: '', tools: [write], events: [{ role: 'user', text }] }, new AbortController().signal);
    expect((await go('첨부 문서의 전화번호를 가려서 보고서로 다시 써 줘')).calls[0].input).toEqual({ markdown: `# 보고\n문의 ${masked}`, preset: 'report' });
    expect((await go('첨부 문서를 보고서로 다시 써 줘')).calls[0].input).toEqual({ markdown: `# 보고\n문의 ${original}`, preset: 'report' });
  });

  it('AI 초안: 연락처를 가려서 쓰라는 지시면 ● 를 되돌리지 않는다', async () => {
    const { draftDocument } = await import('../src/core/ai/draft.js');
    answer = `# 행사 안내\n\n1. 문의: ${masked}`;
    expect((await draftDocument({ instruction: '행사 안내문을 쓰고 담당자 연락처는 가려서 써 줘', preset: 'report' } as never, new AbortController().signal)).markdown).toContain(masked);
    expect((await draftDocument({ instruction: '행사 안내문을 써 줘', preset: 'report' } as never, new AbortController().signal)).markdown).toContain(original);
  });

  it('사용자가 이미 가려 둔 자리 판정은 literal 글에서만 — 앞 답에 실린 가린 꼴은 되돌리기를 끄지 않는다', () => {
    const doc = `문의 ${original}`;
    const shape = maskTable(doc)[0]?.[0];
    expect(shape).toContain('●');
    const firstAnswer = `{"say": "문의 ${shape}"`;
    // 보낸 글 전체(앞 답 포함)를 literal 로 보면 되돌리지 않고, 사용자 글만 보면 되돌린다
    expect(restoreWith(maskTable(`${doc}\n${firstAnswer}`), `문의 ${shape}`)).toBe(`문의 ${shape}`);
    expect(restoreWith(maskTable(`${doc}\n${firstAnswer}`, doc), `문의 ${shape}`)).toBe(doc);
  });

  it('65차: 가리라는 차례의 답 글도 되돌리지 않는다 (누리집에 올릴 요약에 원래 번호를 보였다)', async () => {
    for (const a of [JSON.stringify({ say: `신청인 ${masked}`, calls: [] }), `신청인 ${masked}`]) {
      answer = a;
      expect((await step('누리집 게시판에 올릴 거라 개인정보는 가려서 요약해 줘')).text).toBe(`신청인 ${masked}`);
      expect((await step('요약해 줘')).text).toBe(`신청인 ${original}`);
    }
  });

  it('65차: 가려 만든 글을 다시 만들라는 말은 이어 시키는 말이다, 그 값을 적으라는 말은 새 요청이다', async () => {
    answer = JSON.stringify({ say: '만들었습니다', calls: [{ tool: 'rewrite_paragraph', args: { text: `문의 ${masked}` } }] });
    const first: Events = [{ role: 'user', text: '개인정보는 가려서 보고서로 만들어 줘' }, said('가려서 만들었습니다')];
    for (const next of ['제목을 "민원 접수 대장"으로 바꿔서 다시 만들어 줘', '표로 정리해서 다시 만들어 줘', '조금 더 짧게 줄여 줘', '날짜도 넣어서 다시 저장해 줘', '파일 이름을 바꿔서 다시 저장해 줘']) {
      expect((await run([...first, { role: 'user', text: next }])).calls[0].input, next).toEqual({ text: `문의 ${masked}` });
    }
    for (const next of ['가리지 말고 다시 만들어 줘', '번호는 원래대로 해서 다시 만들어 줘', '연락처를 적어서 다시 만들어 줘', '가리지 말고 똑같이 해 줘']) {
      expect((await run([...first, { role: 'user', text: next }])).calls[0].input, next).toEqual({ text: `문의 ${original}` });
    }
    // 되돌려 달라는 다른 말도 새 요청이다, 안 가려졌다고 탓하는 말은 아니다
    for (const next of ['원래 번호로 다시 만들어 줘', '실제 연락처로 바꿔서 다시 만들어 줘', '가림 없이 다시 만들어 줘', '가려지지 않게 다시 만들어 줘', '●로 나온 곳을 원래 값으로 다시 만들어 줘']) {
      expect((await run([...first, { role: 'user', text: next }])).calls[0].input, next).toEqual({ text: `문의 ${original}` });
    }
    for (const next of ['가리지 않았잖아 다시 만들어 줘', '원래 번호로 나왔어 다시 만들어 줘', '원래 번호는 안 보이게 다시 만들어 줘']) {
      expect((await run([...first, { role: 'user', text: next }])).calls[0].input, next).toEqual({ text: `문의 ${masked}` });
    }
    // 이어 시키며 새로 적은 번호는 그대로, 가린 다른 번호는 가린 채로
    answer = JSON.stringify({ say: '', calls: [{ tool: 'rewrite_paragraph', args: { text: `신청인 ${masked}, 문의 010-●●●●-0000` } }] });
    expect((await run([...first, { role: 'user', text: '문의 전화를 010-9999-0000 으로 바꿔서 다시 만들어 줘' }])).calls[0].input).toEqual({ text: `신청인 ${masked}, 문의 010-9999-0000` });
    answer = JSON.stringify({ say: '', calls: [{ tool: 'rewrite_paragraph', args: { text: `문의 ${masked}` } }] });
    // 하나는 두고 하나는 가리라는 말은 가리기다
    expect((await step('이름은 가리지 말고 연락처는 가려 줘')).calls[0].input).toEqual({ text: `문의 ${masked}` });
  });
});

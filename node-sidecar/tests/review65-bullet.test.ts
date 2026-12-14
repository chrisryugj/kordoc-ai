/** 65차 리뷰: AI 가 ● 를 글머리표로 쓰면 "가린 개인정보를 되돌릴 수 없다"며 문서 만들기를 거절했다 (전화는 되돌릴 수 있는데도).
 *  외부 AI 자리는 이 PC 의 가짜 서버 (모델 이름 끝 ":cloud" 면 외부로 판정해 가린다) */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lastUser, startFakeOpenAi, type ChatBody, type FakeServer } from './ai-fake-server.js';
import { tempDir } from './tmp-dirs.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r65-bullet-');

const { updateSettings } = await import('../src/infra/config.js');
const { agentStep } = await import('../src/core/ai/agent-step.js');
const { condense, hasLeftMasks } = await import('../src/core/ai/condense.js');

let fake: FakeServer;
let reply: (b: ChatBody) => string = () => '';
beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b) => reply(b) });
  await updateSettings({ ai: { provider: 'openai', redact_before_cloud: true, openai: { base_url: `${fake.url}/v1`, model: 'test:cloud' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

const tools = [
  { name: 'write_document', description: '새 문서', inputSchema: { type: 'object', properties: { markdown: { type: 'string' } }, required: ['markdown'] } },
  { name: 'insert_paragraphs', description: '문단 넣기', inputSchema: { type: 'object', properties: { texts: { type: 'array', items: { type: 'string' } } }, required: ['texts'] } },
];
const call = async (tool: string, args: Record<string, unknown>, text = '문의 02-450-7114 로 행사 계획을 한글 문서로 만들어 줘') => {
  reply = () => JSON.stringify({ say: '', calls: [{ tool, args }] });
  return (await agentStep({ system: '', tools, events: [{ role: 'user', text }] }, new AbortController().signal)).calls[0];
};

describe('● 글머리표', () => {
  it('줄 첫머리의 ● 하나와 빈칸은 가린 값이 아니다: 문서를 쓰고 전화는 되돌린다', async () => {
    const c = await call('write_document', { markdown: '# 행사 계획\n● 추진 배경\n  ● 주민 참여를 늘림\n- ● 문의: 02-●●●-7114' });
    expect(lastUser(fake.chats().at(-1)!)).toContain('02-●●●-7114');
    expect(c.inputError).toBeUndefined();
    expect(c.input.markdown).toBe('# 행사 계획\n● 추진 배경\n  ● 주민 참여를 늘림\n- ● 문의: 02-450-7114');
    expect((await call('insert_paragraphs', { texts: ['● 추진 배경', '● 문의: 02-●●●-7114'] })).input.texts).toEqual(['● 추진 배경', '● 문의: 02-450-7114']);
  });

  it('줄 끝이 ● 인 가린 값(주소·주민등록번호) 다음 줄이 ● 글머리표여도 되돌린다', async () => {
    const said = '장소는 서울특별시 종로구 세종대로 209, 주민등록번호 900101-1234567, 문의 02-450-7114 로 문서를 만들어 줘';
    const c = await call('write_document', { markdown: '● 장소: 서울특별시 종로구 ●●●● ●●●\n● 주민등록번호: 900101-●●●●●●●\n\n● 문의: 02-●●●-7114' }, said);
    expect(lastUser(fake.chats().at(-1)!)).toContain('종로구 ●●●● ●●●, 주민등록번호 900101-●●●●●●●');
    expect(c.inputError).toBeUndefined();
    expect(c.input.markdown).toBe('● 장소: 서울특별시 종로구 세종대로 209\n● 주민등록번호: 900101-1234567\n\n● 문의: 02-450-7114');
    // 다음 줄이 글머리표가 아닌 ● 면(줄이 갈린 더 긴 주소) 종전대로 되돌리지 않는다
    for (const next of ['●● 2층', '● ●●']) {
      expect((await call('write_document', { markdown: `장소: 서울특별시 종로구 ●●●● ●●●\n${next}` }, said)).inputError, next).toMatch(/되돌릴 수 없어/);
    }
  });

  it('되돌리지 못한 가린 값은 글머리표 줄에 있어도 종전대로 막는다', async () => {
    // 모양을 바꿔 옮긴 번호, 글 가운데의 ●, 띄어 쓴 주소 꼴("● ●●"), 빈칸 없이 붙은 ●, 혼자 있는 ●
    for (const markdown of ['● 문의: 02-●●●●-7114', '담당 ● 주무관', '● ●● 2층', '●●● 추진 배경', '●7114', '문의\n●']) {
      expect((await call('write_document', { markdown })).inputError, markdown).toMatch(/되돌릴 수 없어/);
    }
  });

  it('줄여 읽은 요점의 ● 글머리표도 되돌리지 못한 값으로 세지 않는다', async () => {
    reply = () => '● 예산을 늘림\n● 문의 02-●●●●-7114';
    const long = `문의 02-450-7114\n${'예산과 일정을 설명하는 문단입니다. '.repeat(400)}`;
    const c = await condense(long, 2_000, new AbortController().signal);
    expect(c.unresolved).toEqual(['●●●', '●●●●'].filter((r) => c.text.includes(`-${r}-`)));
    expect(hasLeftMasks('● 예산을 늘림', ['●'])).toBe(false);
    expect(hasLeftMasks('문의 02-●●●●-7114', c.unresolved)).toBe(true);
  });
});

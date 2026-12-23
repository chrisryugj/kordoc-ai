/** 97차 k25: AI 초안 답을 감싼 글(머리 인사·코드 울타리·맺음 인사)이 한글 문서에 들어갔다.
 *  "네, 작성해 드리겠습니다." 가 문서 제목(# …)이 되고 진짜 제목은 둘째 제목으로 밀렸고, 울타리(```)를 앞뒤 글과 함께 쓰면
 *  울타리 줄과 "도움이 되셨길 바랍니다." 가 본문에 남았다. 길이 한도에서 끊겨 닫는 울타리가 없으면 제목이 "# ```markdown" 이 됐다.
 *  cleanOutput 은 답 전체가 울타리 하나일 때와 "요청하신 …입니다" 꼴 머리말만 걷는다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startFakeOpenAi, CUT, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
  sendReplace: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { draftDocument } from '../src/core/ai/draft.js';
import { unwrapDraft } from '../src/core/ai/prompts.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r97-k25-wrap-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;

let fake: FakeServer;
let reply: (b: ChatBody, n: number) => string = () => '';

beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b, n) => reply(b, n) });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

const BODY = '# 체육대회 개최 알림\n\n1. 관련: 총무과-1234(2026. 3. 5.)\n2. 체육대회를 개최하고자 합니다.  끝.';
const ask = { instruction: '직원 체육대회 개최 알림 공문을 써 줘', preset: '기안문' };
const draft = async (text: string) => {
  reply = () => text;
  return await draftDocument(ask, signal()) as { markdown: string; note?: string };
};

describe('97차 k25: 초안 답을 감싼 글은 문서에 넣지 않는다', () => {
  it.each([
    ['머리 인사', `네, 작성해 드리겠습니다.\n\n${BODY}`],
    ['머리 인사 2', `알겠습니다. 공문을 작성하겠습니다.\n\n${BODY}`],
    ['머리 인사 + 울타리 + 맺음 인사', `네, 작성해 드리겠습니다.\n\n\`\`\`markdown\n${BODY}\n\`\`\`\n\n도움이 되셨길 바랍니다.`],
    ['울타리 + 뒤 설명', `\`\`\`markdown\n${BODY}\n\`\`\`\n\n위 초안은 기안문 형식에 맞춰 작성했습니다.`],
    ['머리말 + 가로줄 + 맺음', `물론입니다! 아래는 체육대회 개최 알림 공문 초안입니다.\n\n---\n\n${BODY}\n\n---\n\n필요한 부분이 있으면 말씀해 주세요.`],
    ['영어 머리말·맺음말', `Sure! Here is the draft:\n\n${BODY}\n\nLet me know if you need any changes.`],
    ['맺음 인사만', `${BODY}\n\n도움이 되셨길 바랍니다.`],
  ])('%s', async (_name, text) => {
    expect((await draft(text)).markdown).toBe(BODY);
  });

  it('길이 한도에서 끊겨 닫는 울타리가 없어도 여는 울타리 줄이 제목이 되지 않는다', async () => {
    const r = await draft(`\`\`\`markdown\n${BODY}${CUT}`);
    expect(r.markdown).toBe(BODY);
    expect(r.note ?? '').toMatch(/끊겨/);
  });

  it('제목 없이 머리 인사로 시작한 답도 인사를 제목으로 삼지 않는다', async () => {
    const r = await draft('네, 작성해 드리겠습니다.\n\n체육대회 개최 알림\n\n1. 체육대회를 개최하고자 합니다.  끝.');
    expect(r.markdown).toBe('# 체육대회 개최 알림\n\n1. 체육대회를 개최하고자 합니다.  끝.');
  });

  it('굵게 쓴 첫 줄은 제목으로 삼는다', async () => {
    const r = await draft('**체육대회 개최 알림**\n\n1. 체육대회를 개최하고자 합니다.  끝.');
    expect(r.markdown).toBe('# 체육대회 개최 알림\n\n1. 체육대회를 개최하고자 합니다.  끝.');
  });
});

describe('97차 k25: 문서 글은 걷지 않는다', () => {
  it('제목 위의 수신 줄·본문의 안내 문장·문서 안 울타리는 그대로', () => {
    // 제목 위에 적은 문서 줄(말 끝이 아닌 줄)
    const top = `수신: 가온도지사(체육진흥과장)\n\n${BODY}`;
    expect(unwrapDraft(top)).toBe(top);
    // 민원 답변의 맺음 안내·공문 첫 문장은 문서 글이다
    const letter = '# 민원 회신\n\n요청하신 자료를 붙임과 같이 제출합니다.\n\n궁금하신 점은 총무과로 말씀해 주세요.';
    expect(unwrapDraft(letter)).toBe(letter);
    const ask2 = '# 안내\n\n1. 신청서를 제출하여 주시기 바랍니다.\n\n많은 참여 바랍니다.';
    expect(unwrapDraft(ask2)).toBe(ask2);
    // 본문 가운데의 울타리(앞에 문서 글이 있다)는 벗기지 않는다
    const code = '# 설치 안내\n\n1. 아래 명령을 실행합니다.\n\n```\nsetup.exe /S\n```\n\n2. 다시 시작합니다.';
    expect(unwrapDraft(code)).toBe(code);
  });
});

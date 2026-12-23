/** 97차 k25: 초안 2단계(표기법 고쳐 쓰기)의 답을 줄 번호만 보고 그 줄에 바꿔 넣어, 답이 조금 틀리면 첫 초안의 줄이 사라지거나 값이 바뀌었다.
 *  줄이 뒤바뀐 답은 항목 순서를 바꾸고, 고친 까닭을 적은 답("날짜 표기를 …로 고쳤습니다.")은 그 줄의 내용을 지우고,
 *  "3줄: …" 처럼 보여 준 줄 머리를 따라 적으면 그 글이 문서에 들어가고, 항목 번호를 빼고 답하면 번호 없는 문단이 됐다.
 *  문서번호·날짜의 숫자를 바꾼 답(총무과-1243)도 지적 건수만 줄면 받아들였다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startFakeOpenAi, lastUser, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
  sendReplace: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { draftDocument } from '../src/core/ai/draft.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r97-k25-fix-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;

let fake: FakeServer;
let reply: (b: ChatBody, n: number) => string = () => '';

beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b, n) => reply(b, n) });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

// 3줄·4줄에 표기법 error("2026.3.5."·"2026.10.5.")가 나는 초안
const L3 = '1. 관련: 총무과-1234(2026.3.5.)';
const L4 = '2. 체육대회를 2026.10.5.에 개최하고자 합니다.';
const REST = '  가. 장소: 시민운동장\n  나. 참가 대상: 전 직원 320명  끝.';
const BAD = `# 체육대회 개최 알림\n\n${L3}\n${L4}\n${REST}`;
const G3 = '1. 관련: 총무과-1234(2026. 3. 5.)';
const G4 = '2. 체육대회를 2026. 10. 5.에 개최하고자 합니다.';
const ask = { instruction: '직원 체육대회 개최 알림 공문을 써 줘', preset: '기안문' };
const draft = async (lines: unknown) => {
  reply = (b) => (lastUser(b).includes('지적된 줄') ? JSON.stringify({ lines }) : BAD);
  return (await draftDocument(ask, signal())).markdown.split('\n');
};

describe('97차 k25: 고쳐 쓰기 답이 그 줄을 고친 글일 때만 바꿔 넣는다', () => {
  it('제대로 고친 줄은 바꿔 넣는다', async () => {
    const md = await draft([{ line: 3, text: G3 }, { line: 4, text: G4 }]);
    expect(md.slice(2, 4)).toEqual([G3, G4]);
  });

  it('줄이 뒤바뀐 답은 넣지 않는다 (항목 순서가 바뀌었다)', async () => {
    const md = await draft([{ line: 3, text: G4 }, { line: 4, text: G3 }]);
    expect(md.slice(2, 4)).toEqual([L3, L4]);
  });

  it('고친 까닭을 적은 답은 넣지 않는다 (그 줄의 내용이 사라졌다)', async () => {
    const md = await draft([{ line: 3, text: '날짜 표기를 "2026. 3. 5."로 고쳤습니다.' }, { line: 4, text: G4 }]);
    expect(md.slice(2, 4)).toEqual([L3, G4]);
  });

  it('한 줄씩 밀린 답은 넣지 않는다', async () => {
    const md = await draft([{ line: 4, text: G3 }, { line: 3, text: '# 체육대회 개최 알림' }]);
    expect(md.slice(0, 4)).toEqual(['# 체육대회 개최 알림', '', L3, L4]);
  });

  it('보여 준 줄 머리("3줄:")를 따라 적은 답은 머리를 떼고 넣는다', async () => {
    const md = await draft([{ line: 3, text: `3줄: ${G3}` }, { line: '4줄', text: `4줄: ${G4}` }]);
    expect(md.slice(2, 4)).toEqual([G3, G4]);
  });

  it('항목 번호·들여쓰기를 빼고 답해도 첫 초안의 번호를 지킨다', async () => {
    const md = await draft([{ line: 3, text: G3.slice(3) }, { line: 4, text: G4.slice(3) }]);
    expect(md.slice(2, 4)).toEqual([G3, G4]);
  });

  it('숫자를 바꾼 답은 넣지 않는다 (문서번호·날짜가 다른 값이 됐다)', async () => {
    const md = await draft([{ line: 3, text: '1. 관련: 총무과-1243(2026. 3. 5.)' }, { line: 4, text: '2. 체육대회를 2026. 10. 15.에 개최하고자 합니다.' }]);
    expect(md.slice(2, 4)).toEqual([L3, L4]);
  });
});

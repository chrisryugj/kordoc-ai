/** 97차 k29: 한 줄 맞춤(ai_fit_lines)이 답의 id 만 믿고 줄인 문장을 넣어, id 가 밀리거나(0부터 센 답) 뒤바뀌면
 *  길이가 비슷한 두 문장이 서로 바뀌어 들어갔다("출근 시간대 …" 줄에 "퇴근 시간대 …" 문장). 숫자·줄인 길이 검사는 둘 다 지난다.
 *  같은 글의 줄이 둘이면 둘 다 첫 줄로 찾아 둘째 줄은 넘친 채 남았다. 가짜 OpenAI 호환 서버, 줄 배치는 진짜 rhwp */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startFakeOpenAi, lastUser, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { fitLinesWithAi, findSpills } from '../src/core/ai/fit-lines.js';
import { generateHwpx } from '../src/core/gongmun/index.js';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r97-k29-fit-');
const signal = () => new AbortController().signal;

// 장평 맞춤 뒤에도 마지막 줄에 몇 글자가 넘치는 줄 (ai-fit-lines 시험의 실측 문장과 그 한 낱말만 바꾼 문장: 글자 폭이 같다)
const LONG = (when: string) => `맞추어진 시간대 집중 관리: ${when} 시간대 배차 및 재배치에 역량 집중 예정`;
const SHORT = (when: string) => `맞추어진 시간대 집중 관리: ${when} 시간대 배차·재배치 집중`;
const doc = (a: string, b: string) => `# 3분기 공공자전거 운영 실적 보고\n\n## 오전 운영\n\n□ 운영 개선 계획\n  ㅇ ${a}\n\n## 오후 운영\n\n□ 운영 개선 계획\n  ㅇ ${b}\n`;

let fake: FakeServer;
let reply: (b: ChatBody) => string = () => '';
/** 보낸 목록의 (번호, 문장) */
const listed = (b: ChatBody) => [...lastUser(b).matchAll(/^(\d+)\. \(\d+자 이상 줄이기\) (.+)$/gm)].map(([, id, text]) => ({ id: Number(id), text }));
const shorten = (text: string) => text.replace('배차 및 재배치에 역량 집중 예정', '배차·재배치 집중');

beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b) => reply(b) });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

const spillsOf = async (markdown: string) => {
  const r = await generateHwpx({ markdown, preset: 'report', preview_only: true, preview_hwpx: true });
  return (await findSpills(Buffer.from(r.preview_hwpx_b64!, 'base64'))).map((s) => s.text);
};

describe('97차 k29: 줄인 문장은 id 가 틀려도 제 줄에 들어간다', () => {
  const MD = doc(LONG('출근'), LONG('퇴근'));
  const GOOD = doc(SHORT('출근'), SHORT('퇴근'));

  it('두 줄이 모두 넘치는 문서다', async () => {
    expect(await spillsOf(MD)).toEqual([LONG('출근'), LONG('퇴근')]);
  });

  it.each([
    ['id 가 뒤바뀐 답', (items: Array<{ id: number; text: string }>) => items.map((it, k) => ({ id: String(items[items.length - 1 - k].id), text: shorten(it.text) }))],
    ['0부터 센 답', (items: Array<{ id: number; text: string }>) => items.map((it) => ({ id: String(it.id - 1), text: shorten(it.text) }))],
    ['id 를 빼고 차례도 바꾼 답', (items: Array<{ id: number; text: string }>) => [...items].reverse().map((it) => ({ id: '', text: shorten(it.text) }))],
  ])('%s', async (_name, answer) => {
    reply = (b) => JSON.stringify({ items: answer(listed(b)) });
    const r = await fitLinesWithAi({ markdown: MD, preset: 'report' }, signal());
    expect(r.markdown).toBe(GOOD);
    expect(r.remaining).toBe(0);
  });

  it('다른 문장을 적은 답(줄인 글이 아님)은 넣지 않는다', async () => {
    reply = (b) => JSON.stringify({ items: listed(b).map((it) => ({ id: String(it.id), text: '예산 집행 실적을 분기마다 점검하고 결과를 부서장에게 보고할 예정' })) });
    const r = await fitLinesWithAi({ markdown: MD, preset: 'report' }, signal());
    expect(r.markdown).toBe(MD);
    expect(r.changes).toEqual([]);
  });
});

describe('97차 k29: 같은 글의 줄이 둘이면 둘 다 줄인다', () => {
  it('둘째 줄도 찾아 고친다', async () => {
    const MD = doc(LONG('출근'), LONG('출근'));
    expect(await spillsOf(MD)).toEqual([LONG('출근'), LONG('출근')]);
    reply = (b) => JSON.stringify({ items: listed(b).map((it) => ({ id: String(it.id), text: shorten(it.text) })) });
    const r = await fitLinesWithAi({ markdown: MD, preset: 'report' }, signal());
    expect(r.markdown).toBe(doc(SHORT('출근'), SHORT('출근')));
    expect(r.remaining).toBe(0);
  });
});

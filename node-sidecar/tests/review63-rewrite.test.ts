/** 63차 리뷰 M1: 긴 글 고쳐 쓰기에서 조각 답이 비거나 크게 짧으면 그 조각은 원문을 두고 알린다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startFakeOpenAi, lastUser, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { rewriteText } from '../src/core/ai/rewrite.js';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r63-rewrite-');
const signal = () => new AbortController().signal;

let fake: FakeServer;
let reply: (b: ChatBody) => string = () => '';
/** 받은 조각을 그대로 돌려준다 */
const echo = (b: ChatBody) => lastUser(b).split('[원문]\n').pop() ?? '';

beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b) => reply(b) });
  // 맥락을 알 수 없는 이 PC 서버(8K 로 봄): 조각은 3천 자 안팎
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

const para = (k: string) => `${k} 문단: ` + `${k}에 관한 내용입니다. `.repeat(250);
const text = [para('첫째'), para('둘째'), para('셋째')].join('\n\n');

describe('M1: 조각 답이 비거나 크게 짧을 때', () => {
  it('가운데 조각 답이 비면 그 조각은 원문을 두고 몇 번째인지 알린다', async () => {
    let n = 0;
    reply = (b) => (++n === 2 ? '' : echo(b));
    const r = await rewriteText({ text, mode: 'polish' }, signal());
    expect(n).toBeGreaterThanOrEqual(3);
    expect(r.text).toContain(para('둘째').trim());
    expect(r.text.length).toBeGreaterThan(text.length - 10);
    expect(r.note).toMatch(/2번째 조각은 AI 답이 비었거나 원문보다 크게 짧아 원문 그대로 두었습니다/);
  });

  it('조각 답이 원문의 몇 분의 일로 줄면(빠뜨림) 원문을 둔다. 사용자 지시 고쳐 쓰기는 짧아도 받는다', async () => {
    let n = 0;
    reply = (b) => (++n === 1 ? '첫째 문단: 줄임.' : echo(b));
    const r = await rewriteText({ text, mode: 'polish' }, signal());
    expect(r.text.startsWith('첫째 문단: 첫째에 관한')).toBe(true);
    expect(r.note).toMatch(/1번째 조각/);
    n = 0;
    const c = await rewriteText({ text, mode: 'custom', instruction: '조각마다 한 줄로 줄여 줘' }, signal());
    expect(c.text.startsWith('첫째 문단: 줄임.')).toBe(true);
    expect(c.note).toBeUndefined();
  });

  it('모든 조각 답이 비면 넣지 않고 오류로 알린다', async () => {
    reply = () => '';
    await expect(rewriteText({ text, mode: 'polish' }, signal())).rejects.toThrow(/결과를 내지 못했습니다/);
  });
});

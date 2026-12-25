/** 97차 k27: 긴 글 줄여 읽기(ai_summarize·ai_draft)의 전체 시간.
 *  앱은 이 두 호출의 답을 1시간까지만 기다린다. 줄여 읽기는 조각마다 모델을 부르고(첫 바퀴 8조각, 요점이 길이 한도에서 끊기면
 *  조각마다 한 번 더, 요점이 아직 길면 다시 줄이는 바퀴) 호출마다의 시간은 모델 몫이라, 느린 모델이면 줄여 읽기만으로 1시간을 넘겨
 *  읽은 것이 통째로 버려진다(호출 수 실측: 요점이 끊기지 않으면 8번, 늘 끊기면 24번. 뒤에 최종 호출이 더 있다).
 *  읽는 시간이 상한을 넘으면 그때까지 읽은 요점으로 넘어가고 일부만 읽었다고 알린다 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lastUser, startFakeOpenAi, CUT, type ChatBody, type FakeServer } from './ai-fake-server.js';
import { tempDir } from './tmp-dirs.js';
import { budget } from './cpu-time.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r97f-condense-');

const { updateSettings } = await import('../src/infra/config.js');
const { condense } = await import('../src/core/ai/condense.js');
const { summarize } = await import('../src/core/summary/index.js');

const DELAY = 150;
let fake: FakeServer;
let reply: (b: ChatBody) => string = () => '';
beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b) => reply(b), delayMs: DELAY });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

/** 조각 번호를 요점에 적는 답 (어느 조각을 읽었는지 보게) */
const noteOf = (b: ChatBody) => `- ${/긴 문서의 (\d+)\/\d+ 부분/.exec(lastUser(b))?.[1] ?? '?'}번 부분의 요점`;
/** 문단마다 번호가 든 긴 글 */
const long = (chars: number) => Array.from({ length: Math.ceil(chars / 100) }, (_, i) => `${i + 1}번 문단. ${'가온시 민원 처리 현황을 적은 글이다. '.repeat(4)}`).join('\n\n');
const signal = () => new AbortController().signal;

describe('긴 글 줄여 읽기: 모델이 느릴 때', () => {
  // 호출 수 실측용: AI_PROBE=1 이면 상한 없이 끝까지 읽는다 (요점이 늘 길이 한도에서 끊기는 가장 나쁜 때와 끊기지 않는 때)
  it.runIf(process.env.AI_PROBE)('실측: 상한 없이 읽는 호출 수와 시간', async () => {
    for (const worst of [false, true]) {
      // 끊긴 요점은 한도(700·1,400토큰)를 다 쓴 길이로 친다
      reply = (b) => (worst ? `${`- 요점 ${'가'.repeat(60)}\n`.repeat((b.max_tokens ?? 700) / 35)}${(b.max_tokens ?? 0) > 700 ? '' : CUT}` : noteOf(b));
      const before = fake.chats().length;
      const t = Date.now();
      const r = await condense(long(600_000), 6_000, signal(), undefined, 1e12);
      process.stderr.write(`[probe] ${worst ? '요점이 늘 끊길 때' : '끊기지 않을 때'}: 호출 ${fake.chats().length - before}번, ${((Date.now() - t) / 1000).toFixed(1)}초(호출마다 ${DELAY}ms), 일부만 ${JSON.stringify(r.partial)}, 잘림 ${!!r.cut}\n`);
    }
  }, 300_000);

  it('읽는 시간이 상한을 넘으면 남은 조각은 읽지 않고, 읽은 요점과 함께 앞에서부터 몇 부분만 읽었는지 돌려준다', async () => {
    reply = noteOf;
    const before = fake.chats().length;
    const t = Date.now();
    const r = await condense(long(600_000), 6_000, signal(), undefined, 400);
    const calls = fake.chats().length - before;
    // 상한 없이는 8번(조각마다 0.15초)을 다 읽는다
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(calls).toBeLessThan(8);
    expect(Date.now() - t).toBeLessThan(budget(400 + 3 * DELAY + 1500));
    expect(r.late).toBe(true);
    expect(r.partial?.read).toBe(calls);
    expect(r.partial?.total).toBeGreaterThan(8);
    expect(r.text).toBe(Array.from({ length: calls }, (_, i) => `- ${i + 1}번 부분의 요점`).join('\n\n'));
  }, 60_000);

  it('요약은 버려지지 않고, 느려서 앞에서부터 일부만 읽었다고 알린다', async () => {
    // 첫 조각을 읽은 뒤부터 시계를 30분 앞으로 (상한 25분)
    const real = Date.now.bind(Date);
    let shift = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + shift);
    reply = (b) => { if (/긴 문서의 1\//.test(lastUser(b))) shift = 30 * 60_000; return /긴 문서의/.test(lastUser(b)) ? noteOf(b) : '## 핵심 내용\n- 민원 처리 현황'; };
    try {
      const s = await summarize({ text: long(600_000) }, signal());
      expect(s.summary).toMatch(/^## 핵심 내용/);
      expect(s.summary).toMatch(/※ AI 답이 느려 \d+부분으로 나눈 문서를 앞에서부터 1부분만 읽고 요약했습니다\. .*더 빠른 AI를 고르세요/);
      expect(s.summary).not.toContain('고르게');
    } finally { vi.restoreAllMocks(); }
  }, 60_000);

  it('제때 답하는 모델은 예전처럼 처음부터 끝까지 고르게 8부분을 읽는다', async () => {
    reply = noteOf;
    const r = await condense(long(600_000), 6_000, signal());
    expect(r.late).toBeUndefined();
    expect(r.partial?.read).toBe(8);
    expect(r.text.split('\n\n')).toHaveLength(8);
  }, 60_000);
});

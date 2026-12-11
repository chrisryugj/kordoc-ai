/** 60차 리뷰 L1: 한 줄 맞춤 답 꼴이 다르면(items 가 객체·null 이 섞임·답이 null) 영어 TypeError 로 실패했다.
 *  배열이 아니면 맞추지 않은 채로 돌려준다 (넘친 줄 수는 그대로 알린다) */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startFakeOpenAi, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { fitLinesWithAi } from '../src/core/ai/fit-lines.js';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r60-fit-');
const signal = () => new AbortController().signal;

// ai-fit-lines.test.ts 와 같은 실측 문단: 장평 맞춤 뒤에도 rhwp 조판에서 마지막 줄에 몇 글자가 넘친다
const LONG = '사고 발생 건수: 9건 보고됨 (경상 8건, 중상 1건), 보험 처리는 완료되었음';
const MD = `# 3분기 공공자전거 운영 실적 보고\n\n## 운영 실적\n\n□ 안전사고 현황\n  ㅇ ${LONG}\n`;

let fake: FakeServer;
let answer = '';
beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: () => answer });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

describe('60차 L1: 한 줄 맞춤 답 꼴이 다르면 맞추지 않은 채로', () => {
  it.each([
    ['items 가 객체', JSON.stringify({ items: { id: '1', text: '짧게' } })],
    ['items 에 null', JSON.stringify({ items: [null] })],
    ['답이 null', 'null'],
    ['items 가 글', JSON.stringify({ items: '1. 짧게' })],
  ])('%s', async (_n, ans) => {
    answer = ans;
    const r = await fitLinesWithAi({ markdown: MD, preset: 'report' }, signal());
    expect(r.markdown).toBe(MD);
    expect(r.changes).toEqual([]);
    expect(r.remaining).toBeGreaterThan(0);
  }, 60_000);
});

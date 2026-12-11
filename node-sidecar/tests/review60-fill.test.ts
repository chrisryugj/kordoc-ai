/** 60차 리뷰 L2: 칸 채우기 답에서 칸 값이 객체면 "[object Object]" 가 칸에 들어갔고, 답이 null 이면 영어 TypeError 로 실패했다.
 *  글자·숫자(와 그 배열)가 아닌 값은 빈칸으로 두고 알린다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startFakeOpenAi, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { suggestFill } from '../src/core/ai/fill.js';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r60-fill-');
const signal = () => new AbortController().signal;

let fake: FakeServer;
let answer = '';
beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: () => answer });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

const fill = (fields: string[]) => suggestFill({ fields, references: [], instruction: '2026. 10. 24. 14:00 체육대회 알림' }, signal());

describe('60차 L2: 칸 값이 글자·숫자가 아니면 빈칸으로 두고 알린다', () => {
  it('객체·참거짓·객체 배열 값은 빈칸, 글자·숫자·글자 배열은 그대로', async () => {
    answer = JSON.stringify({ 제목: { text: '체육대회 개최 알림' }, 일시: ['2026. 10. 24.', '14:00'], 인원: 24, 참가: true, 명단: [{ 이름: '김가온' }], 장소: '시민운동장' });
    const r = await fill(['제목', '일시', '인원', '참가', '명단', '장소']);
    expect(Object.values(r.values).join('\n')).not.toContain('[object Object]');
    expect(r.values).toMatchObject({ 제목: '', 일시: '2026. 10. 24.\n14:00', 인원: '24', 참가: '', 명단: '', 장소: '시민운동장' });
    expect(r.note ?? '').toContain('제목');
    expect(r.note ?? '').toContain('참가');
    expect(r.note ?? '').toContain('명단');
    expect(r.note ?? '').not.toContain('장소');
  });

  it.each([
    ['null', 'null'],
    ['배열', JSON.stringify([{ 제목: '체육대회 개최 알림' }])],
    ['글', JSON.stringify('체육대회 개최 알림')],
  ])('답이 %s 이면 모든 칸을 비우고 알린다', async (_n, ans) => {
    answer = ans;
    const r = await fill(['제목']);
    expect(r.values).toEqual({ 제목: '' });
    expect(r.note ?? '').toMatch(/비워/);
  });

  it('빈 값(null·빈 글)은 알리지 않고 빈칸', async () => {
    answer = JSON.stringify({ 제목: '체육대회 개최 알림', 담당: null, 전화: '' });
    const r = await fill(['제목', '담당', '전화']);
    expect(r.values).toEqual({ 제목: '체육대회 개최 알림', 담당: '', 전화: '' });
    expect(r.note).toBeUndefined();
  });
});

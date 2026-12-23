/** 97차 k25: 칸 채우기(ai_fill_suggest)에서 모른다는 말이 칸 값으로 들어갔다.
 *  모르는 칸은 "" 로 두라고 해도 모델은 "null"·"N/A"·"(알 수 없음)" 을 적고, 네모 칸에는 "true" 를 적는다. 그 글이 서식 칸에 그대로 들어갔다 */

import { describe, it, expect, vi } from 'vitest';

let answer = '';
vi.mock('../src/infra/llm/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/llm/index.js')>()),
  contextCharBudget: async () => 100_000,
  ask: async () => ({ text: answer, redacted: 0, restore: (a: string) => a }),
}));
vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
}));

const { suggestFill } = await import('../src/core/ai/fill.js');

const fields = ['성명', '생년월일(필수)', '신청 사유', '연락처', '금액(원)', '금액(천원)'];
const base = { fields, references: [], instruction: '홍길동(1990. 1. 1.생, 010-1234-5678)의 휴가 신청서. 사유는 가족 행사' };
const fill = async (a: unknown) => {
  answer = typeof a === 'string' ? a : JSON.stringify(a);
  return suggestFill(base, new AbortController().signal);
};

describe('97차 k25: 모른다는 말은 칸 값이 아니다', () => {
  it.each(['null', 'N/A', '(알 수 없음)', '알 수 없음', '""', 'undefined', '모름', '정보 없음', 'true'])('%s', async (v) => {
    const r = await fill({ '성명': '홍길동', '생년월일(필수)': v, '신청 사유': '가족 행사' });
    expect(r.values['생년월일(필수)']).toBe('');
    expect(r.values['성명']).toBe('홍길동');
  });

  it('서식에 쓰는 값("없음"·"해당 없음"·"미정")은 그대로 둔다', async () => {
    const r = await fill({ '성명': '없음', '신청 사유': '해당 없음', '연락처': '미정' });
    expect(r.values).toMatchObject({ '성명': '없음', '신청 사유': '해당 없음', '연락처': '미정' });
  });
});

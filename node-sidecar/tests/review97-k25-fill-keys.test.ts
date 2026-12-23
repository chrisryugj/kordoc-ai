/** 97차 k25: 칸 채우기(ai_fill_suggest) 답의 칸 이름이 서식과 조금 다르면 값이 말없이 버려지고.
 *  스키마를 줘도 강제하지 못하는 연결(구독 프로그램·response_format 을 거절하는 서버)에서는 모델이 칸 이름의 빈칸·"(필수)"·쌍점을
 *  빼거나 붙이고, 답을 {"values": {...}} 로 한 겹 감싼다. 그러면 모든 칸이 빈 채 알림도 없어 "AI 가 채울 것이 없었다" 로 읽혔다. */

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

describe('97차 k25: 칸 이름이 조금 다른 답', () => {
  it('빈칸·쌍점·괄호 덧말만 다른 칸 이름은 같은 칸으로 본다', async () => {
    const r = await fill({ ' 성명 ': '홍길동', '생년월일': '1990. 1. 1.', '신청사유': '가족 행사', '연락처:': '010-1234-5678' });
    expect(r.values).toMatchObject({ '성명': '홍길동', '생년월일(필수)': '1990. 1. 1.', '신청 사유': '가족 행사', '연락처': '010-1234-5678' });
  });

  it('괄호를 빼면 같은 이름이 되는 칸이 둘이면 어느 칸인지 몰라 넣지 않는다', async () => {
    const r = await fill({ '성명': '홍길동', '금액': '1990' });
    expect(r.values['금액(원)']).toBe('');
    expect(r.values['금액(천원)']).toBe('');
  });

  it('한 겹 감싼 답({"values": {...}})은 안쪽을 읽는다', async () => {
    const r = await fill({ values: { '성명': '홍길동', '신청 사유': '가족 행사' } });
    expect(r.values).toMatchObject({ '성명': '홍길동', '신청 사유': '가족 행사' });
  });

  it('맞는 칸 이름이 하나도 없는 답은 비워 두고 알린다', async () => {
    const r = await fill({ name: '홍길동', reason: '가족 행사' });
    expect(Object.values(r.values).every((v) => v === '')).toBe(true);
    expect(r.note ?? '').toMatch(/모든 칸을 비워/);
  });
});

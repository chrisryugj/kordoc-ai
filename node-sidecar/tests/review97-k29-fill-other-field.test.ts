/** 97차 k29: 칸 채우기(ai_fill_suggest)가 칸 이름의 괄호 덧말을 빼고 견주어, 덧말이 서로 다른 칸의 값을 넣었다.
 *  서식 칸이 "금액(천원)" 하나인데 답의 열쇠가 "금액(원)" 이면 원 단위 값 "1,500,000" 이 천원 칸에 들어가고(1,000배),
 *  "주소(자택)" 칸에 "주소(직장)" 의 값이 들어갔다. 모른다는 말 거르기는 영문 성 "NA"(나 씨)를 "N/A" 로 보아 비웠다 */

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

const instruction = '나가온(NA GAON)의 보조금 신청서. 신청 금액 1,500,000원, 직장은 가온시 시청로 1, 자택은 가온시 한빛로 123';
const fill = async (fields: string[], a: unknown) => {
  answer = JSON.stringify(a);
  return suggestFill({ fields, references: [], instruction }, new AbortController().signal);
};

describe('97차 k29: 괄호 덧말이 서로 다른 이름은 다른 칸이다', () => {
  it('"금액(천원)" 칸에 "금액(원)" 의 값을 넣지 않는다', async () => {
    const r = await fill(['성명', '금액(천원)'], { '성명': '나가온', '금액(원)': '1,500,000' });
    expect(r.values).toEqual({ '성명': '나가온', '금액(천원)': '' });
  });

  it('"주소(자택)" 칸에 "주소(직장)" 의 값을 넣지 않는다', async () => {
    const r = await fill(['성명', '주소(자택)'], { '성명': '나가온', '주소(직장)': '가온시 시청로 1' });
    expect(r.values['주소(자택)']).toBe('');
  });

  it('덧말이 한쪽에만 있거나 같으면 종전대로 같은 칸이다', async () => {
    const r = await fill(['성명(필수)', '주소(자택)', '금액 (천원)'], { '성명': '나가온', '주소( 자택 )': '가온시 한빛로 123', '금액(천원):': '1,500' });
    expect(r.values).toEqual({ '성명(필수)': '나가온', '주소(자택)': '가온시 한빛로 123', '금액 (천원)': '1,500' });
  });
});

describe('97차 k29: 모른다는 말 거르기가 값을 지우지 않는다', () => {
  it('영문 성 "NA" 는 값이다', async () => {
    const r = await fill(['영문 성', '영문 이름'], { '영문 성': 'NA', '영문 이름': 'GAON' });
    expect(r.values).toEqual({ '영문 성': 'NA', '영문 이름': 'GAON' });
  });

  it.each(['-', '무', 'x', 'X', '해당사항 없음', 'N/A (해외 거주)', '없음'])('서식에 쓰는 값 "%s" 는 그대로', async (v) => {
    expect((await fill(['성명', '비고'], { '성명': '나가온', '비고': v })).values['비고']).toBe(v);
  });

  it.each(['N/A', 'n/a', '(N/A)', 'null', '모름'])('모른다는 말 "%s" 는 종전대로 빈칸', async (v) => {
    expect((await fill(['성명', '비고'], { '성명': '나가온', '비고': v })).values['비고']).toBe('');
  });
});

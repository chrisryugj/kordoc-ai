/** 덧말이 낀 괄호의 한글 금액 대조 — "금300,000원정도(금오십만원정도)" 처럼 금액과 괄호 사이에 덧말이 끼면 엔진은 한글 금액이 없다고만
 *  지적하고, 3회차에 그 거짓 지적을 걸러 내면서 숫자와 한글 금액이 다른 것까지 지적이 하나도 없게 됐다.
 *  덧말을 떼고 견줘 다르면 엔진의 "한글 금액이 숫자와 다릅니다" 와 같은 지적을 낸다 (r97 5회차) */
import { describe, expect, it } from 'vitest';
import { lintText } from '../src/core/gongmun/lint.js';

const money = (text: string) => lintText(text, { parsed: true }).filter((f) => f.rule.startsWith('MONEY_'));

describe('덧말이 낀 괄호의 한글 금액', () => {
  it.each([
    ['계약금액: 금300,000원정도(금오십만원정도)', '금300,000원정도(금삼십만원정도)'],
    ['지원금: 금300,000원 이내(금오십만원 이내)', '금300,000원 이내(금삼십만원 이내)'],
    ['지원금: 금300,000원 이내(일금 오십만원 이내)', '금300,000원 이내(일금 삼십만원 이내)'],
    ['보증금: 금1,250,000원가량(금일백이십만원가량)', '금1,250,000원가량(금일백이십오만원가량)'],
  ])('숫자와 다르면 지적한다: %s', (text, fixed) => {
    const found = money(text);
    expect(found.map((f) => [f.rule, f.severity, f.category])).toEqual([['MONEY_HANGUL_MISMATCH', 'error', '금액 표기']]);
    // 어느 쪽이 맞는지는 사람이 정한다: 한 번에 고치기에는 넣지 않고 고친 모양만 보인다
    expect(found[0].fix).toBeUndefined();
    expect(found[0].suggestion).toBe(`${fixed} (어느 쪽이 맞는지 확인한 뒤 고치세요)`);
    expect(found[0].excerpt).toBe(text.slice(text.indexOf(': 금') + 2));
  });

  it.each([
    '계약금액: 금300,000원정도(금삼십만원정도)',
    '지원금: 금300,000원 이내(일금 삼십만원 이내)',
    // "일십만"·"십만" 은 같은 금액이다
    '지원금: 금100,000원 이내(금일십만원 이내)',
    '지원금: 금100,000원 이내(금십만원 이내)',
    '지원금: 금120,000,000원 이내(금일억이천만원 이내)',
  ])('숫자와 같으면 지적하지 않는다: %s', (text) => {
    expect(money(text)).toEqual([]);
  });

  it('덧말 없는 괄호는 엔진 지적 그대로다', () => {
    expect(money('계약금액: 금300,000원(금오십만원)').map((f) => f.rule)).toEqual(['MONEY_HANGUL_MISMATCH']);
    expect(money('계약금액: 금300,000원').map((f) => f.rule)).toEqual(['MONEY_NO_HANGUL']);
  });
});

/** 97차 3회: 영수증 금액
 *  "부가세 과세물품가액 16,364" 줄(판매 시점 단말기 영수증의 공급가액 이름표)을 부가세로 읽었다: 합계 18,000원 영수증의 부가세가 16,364원(믿음 0.9,
 *  노란 표시 없음)으로 지출조서에 들어가고 공급가액은 비었다 */
import { describe, expect, it } from 'vitest';
import { linesFromMarkdown, parseReceipt } from '../src/core/receipt/parse.js';

const fields = (md: string) => {
  const f = parseReceipt(linesFromMarkdown(md)).fields;
  return { total: f.total?.value, supply: f.supply?.value, vat: f.vat?.value };
};

describe('"부가세 과세물품가액" 줄은 공급가액이다', () => {
  it('공급가액과 부가세를 제 칸에 읽는다', () => {
    const md = '가온카페\n2026-12-22\n아메리카노 4 4,500 18,000\n합계 18,000\n부가세 과세물품가액 16,364\n부 가 세 1,636\n신용카드 18,000';
    expect(fields(md)).toEqual({ total: '18000', supply: '16364', vat: '1636' });
  });

  it('면세 물품 줄도 부가세가 아니다', () => {
    const md = '가온마트\n2026-12-22\n쌀 10kg 1 32,000\n볼펜 2 1,100 2,200\n부가세 면세물품가액 32,000\n부가세 과세물품가액 2,000\n부가세 200\n합계 34,200\n카드 34,200';
    expect(fields(md)).toEqual({ total: '34200', supply: '2000', vat: '200' });
  });

  it('"부가세 1,636" 줄은 종전대로 부가세', () => {
    expect(fields('가온식당\n2026-12-22\n과세물품가액 16,364\n부가세 1,636\n합계 18,000\n카드 18,000')).toEqual({ total: '18000', supply: '16364', vat: '1636' });
  });
});

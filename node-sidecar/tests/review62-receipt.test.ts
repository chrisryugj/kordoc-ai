/** 62차 리뷰: 영수증 규칙 뽑기
 *  M5 "1, 234, 567"(쉼표마다 빈칸)을 1,234원 믿음 0.92 로 읽었다 */

import { describe, it, expect } from 'vitest';
import { parseReceipt, type ReceiptLine } from '../src/core/receipt/parse.js';

const L = (...rows: Array<string | string[]>): ReceiptLine[] =>
  rows.map((r) => (Array.isArray(r) ? { text: r.join(' '), cells: r, confidence: 0.95 } : { text: r, cells: [r], confidence: 0.95 }));

describe('M5 쉼표 뒤 빈칸', () => {
  it('"1, 234, 567" 은 1,234,567원', () => {
    const r = parseReceipt(L('가온가구', ['합계', '1, 234, 567'], ['신용카드', '1, 234, 567']));
    expect(r.fields.total?.value).toBe('1234567');
    expect(r.fields.total!.confidence).toBeGreaterThan(0.9);
  });

  it('이름표와 한 조각인 "합계 12, 345, 000" 과 "12, 000" 그대로', () => {
    expect(parseReceipt(L('가온', '합계 12, 345, 000')).fields.total?.value).toBe('12345000');
    expect(parseReceipt(L('가온', ['합계', '12, 000'])).fields.total?.value).toBe('12000');
  });
});

describe('M6 한 사진에 영수증 두 장', () => {
  it('합계·날짜가 두 벌이면 알리고 합계·날짜·가게 이름은 0.8 아래', () => {
    const r = parseReceipt(L('가온식당', '2026-11-01', ['합계', '10,000'], '한빛문구', '2026-11-02', ['합계', '20,000']));
    expect(r.multiple).toBe(true);
    expect(r.fields.total!.confidence).toBeLessThan(0.8);
    expect(r.fields.date!.confidence).toBeLessThan(0.8);
  });

  it('합계와 그 결제 줄이 두 벌', () => {
    const r = parseReceipt(L('가온식당', ['합계', '10,000'], ['현금', '10,000'], '한빛문구', ['합계', '20,000'], ['현금', '20,000']));
    expect(r.multiple).toBe(true);
    expect(r.fields.total!.confidence).toBeLessThan(0.8);
  });

  it('사업자번호·날짜가 두 벌 (OCR 이 나란한 두 장을 한 줄로 읽음)', () => {
    const r = parseReceipt(L('가온마트 한빛점 한빛식당', '사업자번호:214-86-00017 105-12-00347대표 최한빛', '[등록]2026-10-28 14:32 일자:2026.10.30.(금)12:41', ['합계', '23,800']));
    expect(r.multiple).toBe(true);
  });

  it('한 장 영수증은 그대로: 할인 전·뒤 합계, 세금계산서의 두 사업자번호, 교환 기한 날짜', () => {
    const discount = parseReceipt(L('가온마트', '2026-11-01', ['합계', '12,000'], ['할인', '2,000'], ['결제금액', '10,000'], ['신용카드', '10,000']));
    expect(discount.multiple).toBeUndefined();
    expect(discount.fields.total).toMatchObject({ value: '10000' });
    expect(discount.fields.total!.confidence).toBeGreaterThan(0.9);
    const invoice = parseReceipt(L('세금계산서', '공급자 등록번호 214-86-00017', '공급받는자 등록번호 105-12-00347', '작성일자 2026-11-01', ['합계금액', '110,000']));
    expect(invoice.multiple).toBeUndefined();
    const exchange = parseReceipt(L('가온옷가게', '2026-11-01', ['합계', '30,000'], ['신용카드', '30,000'], '교환 기한 2026-11-08까지'));
    expect(exchange.multiple).toBeUndefined();
    const split = parseReceipt(L('가온식당', '2026-11-01', ['합계금액', '45,000'], ['현금', '15,000'], ['신용카드', '30,000'], ['승인금액', '30,000']));
    expect(split.multiple).toBeUndefined();
  });
});

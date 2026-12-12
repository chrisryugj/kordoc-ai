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

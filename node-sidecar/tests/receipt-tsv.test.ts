import { describe, expect, it } from 'vitest';
import { toTsv } from '../src/core/receipt/report.js';

describe('지출조서 클립보드 표(TSV)', () => {
  it('영수증에서 읽은 값이 = + @ 로 시작하면 엑셀 수식이 되지 않게 앞에 따옴표를 붙이고, 금액·음수는 그대로 둔다', () => {
    const tsv = toTsv({ headers: ['상호', '금액'], fields: ['vendor', 'amount'], total: ['합계', '-1,500'], rows: [['=HYPERLINK("http://x")', '12,000'], ['@SUM(A1)', '-1,500']], totalAt: 'bottom' } as never);
    const cells = tsv.split('\r\n').map((l) => l.split('\t'));
    expect(cells[1][0]).toBe(`'=HYPERLINK("http://x")`);
    expect(cells[2][0]).toBe(`'@SUM(A1)`);
    expect(cells[2][1]).toBe('-1,500');
    expect(cells[3]).toEqual(['합계', '-1,500']);
  });
});

/** 4회차: 표 합계 점검이 띄어 쓴 음수("- 300")를 양수로 읽던 것.
 *  칸 글을 발췌용 풀기(plainText)로 읽는데, 그 함수는 줄 머리의 "- " 를 목록 기호로 걷는다. 숫자 칸의 "- 300" 이 300 이 되어
 *  맞는 합계(1,000 - 300 = 700)를 "위 칸을 더하면 1300" 이라고 지적했다 */

import { describe, it, expect } from 'vitest';
import type { IRBlock } from 'kordoc';
import { cellNumber, sumFindings } from '../src/core/gongmun/consistency.js';

const blocks = (rows: string[][]): IRBlock[] => [{ type: 'table', table: { rows: rows.length, cols: rows[0].length, hasHeader: true, cells: rows.map((r) => r.map((text) => ({ text, colSpan: 1, rowSpan: 1 }))) } }];
const gfm = (rows: string[][]) => rows.map((r, i) => `| ${r.join(' | ')} |${i === 0 ? `\n|${r.map(() => ' --- ').join('|')}|` : ''}`).join('\n');
const ROWS = [['구분', '금액'], ['수입', '1,000'], ['지출', '- 300'], ['합계', '700']];

describe('표 합계: 띄어 쓴 음수', () => {
  it('"- 300" 은 음수로 읽는다', () => {
    expect(cellNumber('- 300')).toEqual({ value: -300, decimals: 0 });
    expect(cellNumber(' - 1,200원')).toEqual({ value: -1200, decimals: 0, unit: '원' });
    expect(cellNumber('-300')).toEqual({ value: -300, decimals: 0 });
    expect(cellNumber('-')).toEqual({ value: 0, decimals: 0 });
  });

  it('맞는 합계를 지적하지 않는다 (한글 문서의 표·글 파일의 표)', () => {
    expect(sumFindings(blocks(ROWS), '')).toEqual([]);
    expect(sumFindings([], gfm(ROWS))).toEqual([]);
  });

  it('틀린 합계는 음수를 넣어 셈한 값으로 지적한다', () => {
    const f = sumFindings(blocks([...ROWS.slice(0, 3), ['합계', '1,300']]), '');
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('1,300인데, 위 칸을 더하면 700입니다');
  });
});

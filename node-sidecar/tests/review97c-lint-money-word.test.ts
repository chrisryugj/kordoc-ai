/** 97차 3회: 표기법 검사의 금액 지적 (실제 공문 270건을 읽어 본 것)
 *  "금300,000원정도(금삼십만원정도)" 처럼 금액과 괄호 사이에 덧말이 있으면 한글 금액이 없다고 지적하고,
 *  고치면 "금300,000원(금삼십만원)정도(금삼십만원정도)" 로 한글 금액이 두 번 들어갔다 */
import { describe, expect, it } from 'vitest';
import { lintText, replaceWords } from '../src/core/gongmun/lint.js';

/** 한 번에 고치기와 같은 바꾸기 */
const applyFixes = (text: string) => lintText(text, { parsed: true }).reduce((t, f) => (f.fix ? replaceWords(t, f.fix.from, f.fix.to).text : t), text);

describe('H2 금액 뒤 덧말과 괄호 한글 금액', () => {
  it('한글 금액이 이미 있으면 없다고 지적하지 않는다', () => {
    const text = '다. 소요예산: 금300,000원정도(금삼십만원정도)';
    expect(lintText(text, { parsed: true }).filter((x) => x.rule === 'MONEY_NO_HANGUL')).toEqual([]);
    expect(applyFixes(text)).toBe(text);
  });

  it('한글 금액이 없으면 종전대로 지적한다', () => {
    const f = lintText('다. 소요예산: 금300,000원정도 (예산 범위 내)', { parsed: true }).filter((x) => x.rule === 'MONEY_NO_HANGUL');
    expect(f).toHaveLength(1);
  });
});

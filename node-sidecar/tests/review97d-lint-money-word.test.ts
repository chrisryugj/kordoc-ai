/** 97차 4회: 표기법 검사의 금액 지적 (3회차 고침을 다시 본 것)
 *  금액 뒤 덧말을 띄어 쓰거나("금300,000원 이내(금삼십만원 이내)") 괄호 안을 "일금" 으로 적으면 여전히 한글 금액이 없다고 지적하고,
 *  고치면 "금300,000원(금삼십만원) 이내(금삼십만원 이내)" 로 두 번 들어갔다 */
import { describe, expect, it } from 'vitest';
import { lintText, replaceWords } from '../src/core/gongmun/lint.js';

/** 한 번에 고치기와 같은 바꾸기 */
const applyFixes = (text: string) => lintText(text, { parsed: true }).reduce((t, f) => (f.fix ? replaceWords(t, f.fix.from, f.fix.to).text : t), text);
const noHangul = (text: string) => lintText(text, { parsed: true }).filter((x) => x.rule === 'MONEY_NO_HANGUL');

describe('금액 뒤 띄어 쓴 덧말과 괄호 한글 금액', () => {
  it('한글 금액이 이미 있으면 없다고 지적하지 않는다', () => {
    for (const text of [
      '다. 소요예산: 금300,000원 이내(금삼십만원 이내)',
      '다. 소요예산: 금300,000원 정도 (금삼십만원 정도)',
      '다. 소요예산: 금300,000원으로 (일금 삼십만원)',
      '다. 소요예산: 금300,000원정(일금삼십만원정)',
    ]) {
      expect(noHangul(text), text).toEqual([]);
      expect(applyFixes(text), text).toBe(text);
    }
  });

  it('한글 금액이 없으면 종전대로 지적한다', () => {
    expect(noHangul('다. 소요예산: 금300,000원 범위 내에서 집행')).toHaveLength(1);
    expect(noHangul('다. 소요예산: 금300,000원 이내 (예산 범위 내)')).toHaveLength(1);
    expect(noHangul('다. 계약금액은 금300,000원이며 (주)금일건설과 계약')).toHaveLength(1);
  });
});

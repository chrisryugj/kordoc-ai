/** 97차 3회: 표기법 검사의 고칠 값 (실제 공문 270건을 읽어 본 것)
 *  줄표 날짜 뒤에 마침표가 이미 있으면("유효기간: 2026-08-16 ~ 2029-08-15. 끝.") 고칠 값이 날짜만 바꿔 "2029. 8. 15.. 끝." 이 됐다 */
import { describe, expect, it } from 'vitest';
import { lintText, replaceWords } from '../src/core/gongmun/lint.js';

/** 한 번에 고치기와 같은 바꾸기 */
const applyFixes = (text: string) => lintText(text, { parsed: true }).reduce((t, f) => (f.fix ? replaceWords(t, f.fix.from, f.fix.to).text : t), text);

describe('H1 줄표 날짜 뒤 마침표', () => {
  it('마침표가 이미 있으면 겹쳐 찍지 않는다', () => {
    const text = '라. 유효기간 : 2026-08-16 ~ 2029-08-15. 끝.';
    const f = lintText(text, { parsed: true }).filter((x) => x.rule === 'DATE_HYPHEN');
    expect(f.map((x) => x.fix)).toEqual([{ from: '2026-08-16', to: '2026. 8. 16.' }, { from: '2029-08-15.', to: '2029. 8. 15.' }]);
    expect(applyFixes(text)).not.toContain('..');
    expect(applyFixes(text)).toContain('2029. 8. 15. 끝.');
  });

  it('마침표 뒤에 숫자가 이어지면(소수·번호) 날짜만 고친다', () => {
    const f = lintText('기준일 2026-08-16.5판 참조', { parsed: true }).find((x) => x.rule === 'DATE_HYPHEN');
    expect(f?.fix?.from ?? '2026-08-16').toBe('2026-08-16');
  });
});

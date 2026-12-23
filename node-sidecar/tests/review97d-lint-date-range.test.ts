/** 97차 4회: 표기법 검사의 고칠 값 (실제 공문 390건을 읽어 본 것)
 *  줄표 날짜 범위의 뒤 날짜를 월·일만 적으면("근무변경(현장대응단, 2026-06-11~06-15)") 앞 날짜만 고쳐져 "2026. 6. 11.~06-15" 가 됐다:
 *  엔진은 연도가 있는 앞 날짜만 지적한다 */
import { describe, expect, it } from 'vitest';
import { lintText, replaceWords } from '../src/core/gongmun/lint.js';

/** 한 번에 고치기와 같은 바꾸기 */
const applyFixes = (text: string) => lintText(text, { parsed: true }).reduce((t, f) => (f.fix ? replaceWords(t, f.fix.from, f.fix.to).text : t), text);
const fixes = (text: string) => lintText(text, { parsed: true }).filter((x) => x.rule === 'DATE_HYPHEN').map((x) => x.fix);

describe('줄표 날짜 범위의 뒤 날짜', () => {
  it('월·일만 적은 뒤 날짜도 함께 고친다', () => {
    expect(fixes('제목 근무변경(현장대응단, 2026-06-11~06-15)')).toEqual([{ from: '2026-06-11~06-15', to: '2026. 6. 11.~6. 15.' }]);
    expect(applyFixes('가. 기간: 2026-06-11~06-15')).toBe('가. 기간: 2026. 6. 11.~6. 15.');
    // 파싱한 글의 물결은 "\~" 로 온다
    expect(applyFixes('제목 근무변경(현장대응단, 2026-06-11\\~06-15)')).toBe('제목 근무변경(현장대응단, 2026. 6. 11.\\~6. 15.)');
    // 마침표가 이미 있으면 겹쳐 찍지 않는다
    expect(applyFixes('가. 기간: 2026-06-11.∼06-15. 끝.')).toBe('가. 기간: 2026. 6. 11.∼6. 15. 끝.');
    expect(applyFixes('가. 기간: 2026-12-28~1-3')).toBe('가. 기간: 2026. 12. 28.~1. 3.');
  });

  it('연도까지 적은 뒤 날짜는 종전대로 따로 고친다', () => {
    expect(applyFixes('가. 기간: 2026-06-11~2026-06-15')).toBe('가. 기간: 2026. 6. 11.~2026. 6. 15.');
  });

  it('날짜가 아닌 뒤 글은 건드리지 않는다', () => {
    expect(fixes('가. 기간: 2026-06-11~15')).toEqual([{ from: '2026-06-11', to: '2026. 6. 11.' }]);
    expect(fixes('가. 문서: 2026-06-11~13-45 참조')).toEqual([{ from: '2026-06-11', to: '2026. 6. 11.' }]);
    expect(fixes('가. 문서: 2026-06-11~06-15-3 참조')).toEqual([{ from: '2026-06-11', to: '2026. 6. 11.' }]);
  });
});

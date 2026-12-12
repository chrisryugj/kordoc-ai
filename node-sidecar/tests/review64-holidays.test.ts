/** 64차: 설정 "더 쉬는 날" 한 줄 읽기(parseExtraHoliday)의 정규식이 이름 뒤 긴 빈칸에 제곱으로 걸렸다
 *  (빈칸 3만 2천 자 한 줄 0.5초, 4천 자 100줄 0.8초) → 끝 빈칸을 먼저 걷고 \s+(\S.*)$ 꼴, 줄 길이 상한 */

import { describe, it, expect } from 'vitest';
import { holidaysBetween, MAX_HOLIDAY_LINE, parseExtraHoliday } from '../src/core/inbox/holidays.js';

describe('더 쉬는 날 한 줄 읽기', () => {
  it('이름 뒤 긴 빈칸도 곧바로', () => {
    const line = `2026-06-03 a${' '.repeat(32_000)}b`;
    let t = performance.now();
    expect(parseExtraHoliday(line)).toBeUndefined(); // 상한을 넘는 줄은 날로 보지 않는다
    const big = `2026-06-03 a${' '.repeat(150)}b`;
    expect(parseExtraHoliday(big)?.name).toBe(`a${' '.repeat(150)}b`);
    t = performance.now();
    holidaysBetween(2025, 2028, Array.from({ length: 100 }, () => `2026-06-03 x${' '.repeat(4000)}y`));
    expect(performance.now() - t).toBeLessThan(150);
  });

  it('상한 안 줄은 그대로 읽는다', () => {
    expect(parseExtraHoliday('2026-06-03 지방선거')).toEqual({ date: '2026-06-03', name: '지방선거' });
    expect(parseExtraHoliday('  2026-06-03   지방선거  ')).toEqual({ date: '2026-06-03', name: '지방선거' });
    expect(parseExtraHoliday('2026-06-03')).toEqual({ date: '2026-06-03', name: '기관 지정 휴일' });
    expect(parseExtraHoliday('2026-06-03    ')).toEqual({ date: '2026-06-03', name: '기관 지정 휴일' });
    expect(parseExtraHoliday('2026-02-30 없는 날')).toBeUndefined();
    expect(parseExtraHoliday('2026-06-03지방선거')).toBeUndefined();
    expect(parseExtraHoliday(`2026-06-03 ${'가'.repeat(MAX_HOLIDAY_LINE)}`)).toBeUndefined();
  });

  it('빈칸이 많은 줄 하나도 상한 안에서 곧바로', () => {
    const t = performance.now();
    for (let i = 0; i < 1000; i++) parseExtraHoliday(`2026-06-03 a${' '.repeat(180)}b`);
    expect(performance.now() - t).toBeLessThan(100);
  });
});

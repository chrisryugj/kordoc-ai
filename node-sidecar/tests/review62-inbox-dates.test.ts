/** 62차 리뷰: 받은 공문 기한 셈
 *  M1 시행일 없는 공문의 연도 없는 기한을 넣은 날 앞뒤 반년으로 갈라, 6월 20일에 넣은 "12. 31.까지" 가 지난해(171일 지남)가 됐다
 *     → 지난 쪽은 60일 창만, 그 밖은 앞으로 오는 해 */

import { describe, it, expect } from 'vitest';
import { extractInbox } from '../src/core/inbox/extract.js';
import { aroundDay, isoOf } from '../src/core/inbox/dates.js';

const letter = (body: string) => ['가온시', '수신 각 부서장', '제목 연말 실적 제출', '1. 관련 업무를 추진 중입니다.', `2. ${body} 끝.`, '가온시장'].join('\n');
const guess = (today: string, m: number, d: number) => isoOf(undefined, undefined, String(m), String(d), aroundDay(today));

describe('M1 시행일 없는 공문의 연도 없는 기한', () => {
  it('6월 20일에 넣은 "12. 31.까지" 는 올해 12월 31일', () => {
    const r = extractInbox(letter('각 부서는 실적을 12. 31.까지 제출하여 주시기 바랍니다.'), '2026-06-20');
    expect(r.sent_date).toBeUndefined();
    expect(r.requests[0]?.due).toBe('2026-12-31');
  });

  it('넣은 날 뒤로 반년 넘게 남은 기한도 앞으로 오는 해', () => {
    expect(guess('2026-06-20', 12, 21)).toBe('2026-12-21');
    expect(guess('2026-06-30', 12, 31)).toBe('2026-12-31');
    expect(guess('2026-05-01', 11, 30)).toBe('2026-11-30');
    expect(guess('2026-01-10', 11, 1)).toBe('2026-11-01');
  });

  it('지난 쪽은 60일 창: 그 안이면 지난 날짜, 넘으면 다음 해', () => {
    // 늦게 넣은 공문의 지난 기한
    expect(guess('2026-06-20', 5, 1)).toBe('2026-05-01');
    expect(guess('2027-01-03', 12, 30)).toBe('2026-12-30');
    // 60일보다 앞이면 다음 해
    expect(guess('2026-06-20', 4, 1)).toBe('2027-04-01');
    expect(guess('2026-11-20', 1, 5)).toBe('2027-01-05');
  });
});

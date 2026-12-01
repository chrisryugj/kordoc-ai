/** 점검 지적 → 쪽 찾기 */
import { describe, it, expect } from 'vitest';
import { findPage } from '../src/core/gongmun/pages.js';

describe('findPage', () => {
  it('표 칸을 이은 " · " 가 든 지적도 쪽을 찾는다', () => {
    const pages = ['1쪽머리말', '일시2026.11.5장소시청'];
    expect(findPage(pages, '일시 · 2026.11.5 · 장소')).toBe(2);
    expect(findPage(pages, '없는 글입니다')).toBeUndefined();
  });
});

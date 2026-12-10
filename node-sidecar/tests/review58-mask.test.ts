/** 58차 리뷰: 외부 AI 가림
 *  모두 ● 인 꼴 되돌리기 오적용 · 붙여 쓰거나 빈칸으로 띄운 주민번호 · 폭 없는 글자가 낀 번호 */

import { describe, it, expect } from 'vitest';
import { maskTable, restoreWith } from '../src/infra/llm/index.js';

describe('L1: 모두 ● 인 꼴은 보낸 글에서 그 앞에 있던 낱말이 답에도 있을 때만 되돌린다', () => {
  const src = '신청인 주소: 가온시 시청로1\n행사 장소는 추후 안내';

  it('모델이 스스로 쓴 같은 길이 ● 자리표시는 그대로 둔다', () => {
    const table = maskTable(src);
    for (const a of ['행사 장소: ●●●● (추후 확정)', '참석 인원 ●●●●명 예정', '일시: ●●●●년 ●월 ●일', '회신 기한 ●●●● 까지']) {
      expect(restoreWith(table, a), a).toBe(a);
    }
  });

  it('시·구 이름 뒤의 가린 주소는 되돌린다 (빈칸이 달라도)', () => {
    const table = maskTable(src);
    expect(restoreWith(table, '주소는 가온시 ●●●● 입니다')).toBe('주소는 가온시 시청로1 입니다');
    expect(restoreWith(table, '주소는 가온시  ●●●●.')).toBe('주소는 가온시  시청로1.');
    expect(restoreWith(table, '가온시 ●●●●, 그리고 참석 인원 ●●●●명')).toBe('가온시 시청로1, 그리고 참석 인원 ●●●●명');
  });

  it('앞 낱말을 모르는 손으로 만든 대응표의 모두 ● 꼴은 되돌리지 않는다', () => {
    expect(restoreWith([['●●●●', '시청로1']], '가온시 ●●●●')).toBe('가온시 ●●●●');
    // ● 아닌 글자가 든 꼴은 종전대로
    expect(restoreWith([['●●● ●●', '달빛로 56']], '가온시 ●●● ●● 입니다')).toBe('가온시 달빛로 56 입니다');
  });
});

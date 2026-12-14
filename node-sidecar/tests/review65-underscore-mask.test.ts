/** 65차 리뷰: 밑줄로 이은 파일 이름("신청서_홍길동_900101-1234567.hwpx")과 영문에 바로 붙은 번호가 가려지지 않고 외부 AI 로 나갔다 */

import { describe, expect, it } from 'vitest';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';

describe('밑줄·영문에 닿은 번호', () => {
  it('파일 이름 속 주민등록번호·전화·전자우편을 가리고 밑줄과 확장자는 그대로 둔다', () => {
    expect(maskForCloud('[1] (신청서_홍길동_900101-1234567.hwpx · 1쪽)')).toBe('[1] (신청서_홍길동_900101-●●●●●●●.hwpx · 1쪽)');
    expect(maskForCloud('=== 참고 문서: 010-1234-5678_김가온_접수.hwpx ===')).toBe('=== 참고 문서: 010-●●●●-5678_김가온_접수.hwpx ===');
    expect(maskForCloud('- C:\\민원\\신청서_홍길동_900101-1234567_010-1234-5678.hwpx')).not.toMatch(/1234567|-1234-/);
    expect(maskForCloud('신청서_010_1234_5678_접수.pdf')).toBe('신청서_010_●●●●_5678_접수.pdf');
    expect(maskForCloud('붙임 1. 신분증사본_900101-1234567.pdf 1부.')).not.toContain('1234567');
    expect(maskForCloud('카드사본_1234-5678-9012-3456.pdf')).not.toContain('5678');
  });

  it('영문에 바로 붙은 전화·주민등록번호', () => {
    expect(maskForCloud('Tel010-1234-5678, T02-450-1234')).toBe('Tel010-●●●●-5678, T02-●●●-1234');
    expect(maskForCloud('ID900101-1234567')).toBe('ID900101-●●●●●●●');
  });

  it('번호가 아닌 밑줄 글과 관리번호는 그대로', () => {
    for (const t of ['보고서_20261214_최종_2.hwpx', '파일 202612_1234567.hwp', 'IMG_20261214_123456.jpg', '성명 ____________ (인) 2026. 12. 14.', 'user_name_01@korea_kr', 'ISBN978-89-1234-567-8', 'KCS_14_20_10_2026', 'A2026-1234-5678', 'view.do?cntntsId=CNTNTS_0000001234567']) expect(maskForCloud(t), t).toBe(t);
  });

  it('밑줄이 든 전자우편은 종전대로, 가린 값은 되돌린다', () => {
    expect(maskForCloud('hong_gildong@korea.kr')).not.toContain('gildong');
    const t = '신청서_홍길동_900101-1234567_010-1234-5678.hwpx';
    expect(restoreWith(maskTable(t), maskForCloud(t))).toBe(t);
  });
});

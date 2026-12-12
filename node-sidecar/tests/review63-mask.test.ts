/** 63차 리뷰: 외부 AI 가림
 *  HTML 표(칸을 합친 표)의 칸에 나눠 적은 번호·연락처 열 · 놓친 꼴(밑줄 주민번호, 붙여 쓴 카드, [at] 전자우편, 다른 모양 숫자, 차량번호) */

import { describe, it, expect } from 'vitest';
import { maskForCloud } from '../src/infra/llm/index.js';

const leaks = (text: string, secret: string) => maskForCloud(text).includes(secret);

describe('M5: HTML 표', () => {
  it('한 줄 HTML 표의 칸에 나눠 적은 전화를 가린다', () => {
    const t = '<table><tr><td colspan="2">신청인</td></tr><tr><td>전화</td><td>010</td><td>1234</td><td>5678</td></tr></table>';
    expect(maskForCloud(t)).toBe(t.replace('<td>1234</td>', '<td>●●●●</td>'));
  });

  it('kordoc 꼴(줄마다 <tr>)의 연락처 열 앞 0 빠진 번호, 합친 칸 뒤 열도 머리를 맞춰 찾는다', () => {
    const t = [
      '<table>',
      '<tr><th>구분</th><th>성명</th><th>연락처</th></tr>',
      '<tr><td rowspan="2">위원</td><td>김가온</td><td>1023456789</td></tr>',
      '<tr><td>이나래</td><td>1098765432</td></tr>',
      '<tr><td colspan="2">합계</td><td>2</td></tr>',
      '</table>',
    ].join('\n');
    const out = maskForCloud(t);
    expect(out).not.toContain('1023456789');
    expect(out).not.toContain('1098765432');
    expect(out).toContain('<td>2</td>');
    expect(out).toContain('<td>김가온</td>');
  });

  it('안쪽 표의 칸도 제 머리로 보고, 바깥 칸 글은 흐트러지지 않는다', () => {
    const t = '<table>\n<tr><th>항목</th><th>내용</th></tr>\n<tr><td>담당</td><td><table>\n<tr><th>이름</th><th>휴대폰</th></tr>\n<tr><td>김가온</td><td>1023456789</td></tr>\n</table></td></tr>\n</table>';
    expect(leaks(t, '1023456789')).toBe(false);
  });

  it('번호가 아닌 칸·건수 열은 그대로 (통계 표)', () => {
    const t = '<table>\n<tr><th>연도</th><th>전화 상담 건수</th></tr>\n<tr><td>2026</td><td>1023456789</td></tr>\n<tr><td>2025</td><td>010</td><td>1234</td></tr>\n</table>';
    expect(maskForCloud(t)).toBe(t);
    // 실문서(엑셀 통계 표): 이웃한 숫자 칸이 주민번호·대표번호 꼴이 된다
    const stats = '<table>\n<tr><th>구분</th><th>인원</th><th>금액</th><th>전입</th><th>순이동</th></tr>\n<tr><td>계</td><td>971011</td><td>1107155</td><td>1572</td><td>-2064</td></tr>\n</table>';
    expect(maskForCloud(stats)).toBe(stats);
  });

  it('칸에 나눠 적은 주민번호는 줄표 칸이 있거나 그 줄·머리에 "주민"이 있으면 가린다', () => {
    expect(leaks('<table><tr><td>김가온</td><td>900101</td><td>-</td><td>1234567</td></tr></table>', '1234567')).toBe(false);
    expect(leaks('<table>\n<tr><th>성명</th><th colspan="2">주민등록번호</th></tr>\n<tr><td>김가온</td><td>900101</td><td>1234567</td></tr>\n</table>', '1234567')).toBe(false);
  });
});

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

describe('L3: 가림이 놓치던 꼴', () => {
  it('밑줄로 이은 주민번호 (이름표가 있을 때, 없으면 날짜·성별 자리를 본다)', () => {
    expect(maskForCloud('주민번호 900101_1234567')).toBe('주민번호 900101_●●●●●●●');
    // 이름표 없는 꼴도 생년월일·성별 자리가 맞으면 가린다 (63차 약점: 붙여 쓴 꼴과 같은 판정)
    expect(leaks('김가온 900101_1234567 참석', '1234567')).toBe(false);
    expect(leaks('파일 202612_1234567.hwp', '1234567')).toBe(true);
  });

  it('이름표 붙은 붙여 쓴 16자리 카드 (룬 검사에 안 맞아도). 이름표 없으면 그대로', () => {
    expect(maskForCloud('카드번호 1234567890123456')).toBe('카드번호 1234●●●●●●●●3456');
    expect(maskForCloud('<table><tr><th>카드</th></tr><tr><td>1234567890123456</td></tr></table>')).toContain('1234●●●●●●●●3456');
    expect(maskForCloud('관리번호 1234567890123456')).toBe('관리번호 1234567890123456');
  });

  it('[at]·[dot] 로 풀어 쓴 전자우편', () => {
    expect(maskForCloud('메일 hong [at] korea [dot] kr')).toBe('메일 h●●● [at] korea [dot] kr');
    expect(maskForCloud('문의: gildong.hong{at}gaon.go.kr')).toBe('문의: g●●●●●●●●●●●{at}gaon.go.kr');
    // 도메인 꼴이 아니면 그대로
    expect(maskForCloud('회의 [at] 3시')).toBe('회의 [at] 3시');
  });

  it('다른 모양 숫자로 쓴 번호: 아라비아·수학 굵은·동그라미 숫자, 숫자 옆 키릴 О', () => {
    for (const [text, secret] of [
      ['연락처 ٠١٠-١٢٣٤-٥٦٧٨', '١٢٣٤'],
      ['연락처 ۰۱۰-۱۲۳۴-۵۶۷۸', '۱۲۳۴'],
      ['연락처 𝟎𝟏𝟎-𝟏𝟐𝟑𝟒-𝟓𝟔𝟕𝟖', '𝟏𝟐𝟑𝟒'],
      ['연락처 ⓪①⓪-①②③④-⑤⑥⑦⑧', '①②③④'],
      ['연락처 О10-1234-5678', '1234'],
      ['주민등록번호 ٩٠٠١٠١-١٢٣٤٥٦٧', '١٢٣٤٥٦٧'],
    ]) expect(leaks(text, secret), text).toBe(false);
    // 길이는 그대로 (수학 숫자는 UTF-16 두 칸이라 ● 둘)
    expect(maskForCloud('연락처 𝟎𝟏𝟎-𝟏𝟐𝟑𝟒-𝟓𝟔𝟕𝟖')).toBe('연락처 𝟎𝟏𝟎-●●●●●●●●-𝟓𝟔𝟕𝟖');
  });

  it('동그라미 숫자 글머리·러시아 글은 그대로', () => {
    for (const t of ['① 개요 ② 추진 계획 ③ 행정사항', '①②③④⑤⑥⑦⑧⑨', 'Остров 2026', '② 2026. 1. 5.(월) 10:00']) expect(maskForCloud(t), t).toBe(t);
  });

  it('차량번호는 차량 이름표가 있을 때 뒤 4자리를 가리고, 판결 인용은 그대로', () => {
    expect(maskForCloud('차량 12가3456')).toBe('차량 12가●●●●');
    expect(maskForCloud('- 차량번호: 123가 4567')).toBe('- 차량번호: 123가 ●●●●');
    expect(maskForCloud('<table><tr><th>차량번호</th></tr><tr><td>96거9823</td></tr></table>')).toContain('96거●●●●');
    expect(maskForCloud('대법원 96다1234 판결')).toBe('대법원 96다1234 판결');
    expect(maskForCloud('유세차량을 손괴한 행위(서울고법 1998. 10. 13. 선고 98노 1925 판결)')).toBe('유세차량을 손괴한 행위(서울고법 1998. 10. 13. 선고 98노 1925 판결)');
  });
});

/** 63차 약점: 외부 AI 가림이 놓치던 꼴과 표 칸 되돌리기
 *  - 이름표 없는 밑줄 주민번호(900101_1234567), 한글로 읽어 쓴 숫자("공일공 일이삼사 오육칠팔"·"영일영"), JSON 이스케이프("010-1234")
 *  - HTML 표 칸에 나눠 적은 번호의 가린 칸("●●●●")이 답에서 되돌려지지 않았다: 앞 낱말이 태그 너머라 없었고, 명부는 사람마다 모양이 같았다
 *    → 앞 칸 글(같으면 뒤 칸 글까지)로 가르는 칸 단위 대응표 */

import { describe, it, expect } from 'vitest';
import { maskForCloud, maskTable, restoreWith, ambiguousMasks } from '../src/infra/llm/index.js';

const leaks = (text: string, secret: string) => maskForCloud(text).includes(secret);

describe('놓치던 꼴', () => {
  it('이름표 없는 밑줄 주민번호', () => {
    expect(maskForCloud('김가온 900101_1234567 참석')).toBe('김가온 900101_●●●●●●● 참석');
    // 있을 수 없는 생년월일(파일 이름의 날짜·일련번호)은 그대로
    expect(leaks('파일 202612_1234567.hwp', '1234567')).toBe(true);
  });

  it('한글로 읽어 쓴 숫자 (공·영 = 0)', () => {
    expect(maskForCloud('연락처 공일공 일이삼사 오육칠팔')).toBe('연락처 공일공 ●●●● 오육칠팔');
    expect(maskForCloud('연락처 영일영-일이삼사-오육칠팔')).toBe('연락처 영일영-●●●●-오육칠팔');
    // 숫자 글자로만 된 낱말이라도 번호 꼴이 아니면 그대로
    expect(maskForCloud('삼일절 행사 일이삼 차 회의, 육이오 전쟁')).toBe('삼일절 행사 일이삼 차 회의, 육이오 전쟁');
  });

  it('JSON 이스케이프한 숫자·줄표', () => {
    expect(maskForCloud('{"tel":"010\\u002d1234\\u002d5678"}')).toBe('{"tel":"010\\u002d●●●●\\u002d5678"}');
    expect(maskForCloud('{"rrn":"900101\\u002D1234567"}')).toBe('{"rrn":"900101\\u002D●●●●●●●"}');
  });

  it('<table> 없이 붙인 칸 조각도 칸에 나눠 적은 번호를 본다', () => {
    expect(maskForCloud('<td>010</td><td>1234</td><td>5678</td>')).toBe('<td>010</td><td>●●●●</td><td>5678</td>');
  });
});

describe('표 칸 단위 되돌리기', () => {
  const roster = '<table><tr><th>성명</th><th>전화</th><th></th><th></th></tr>'
    + '<tr><td>김가온</td><td>010</td><td>1234</td><td>5678</td></tr>'
    + '<tr><td>박하늘</td><td>010</td><td>9876</td><td>4321</td></tr></table>';

  it('답이 보낸 HTML 그대로면 원래 번호로', () => {
    const sent = maskForCloud(roster);
    expect(sent).toContain('<td>010</td><td>●●●●</td><td>5678</td>');
    expect(restoreWith(maskTable(roster), sent)).toBe(roster);
    expect(ambiguousMasks(roster)).toEqual([]);
  });

  it('답이 마크다운 표로 바꿔 써도 앞뒤 칸으로 사람마다', () => {
    const answer = '| 성명 | 전화 |\n| --- | --- |\n| 김가온 | 010 | ●●●● | 5678 |\n| 박하늘 | 010 | ●●●● | 4321 |';
    expect(restoreWith(maskTable(roster), answer)).toBe('| 성명 | 전화 |\n| --- | --- |\n| 김가온 | 010 | 1234 | 5678 |\n| 박하늘 | 010 | 9876 | 4321 |');
  });

  it('줄표 칸을 사이에 둔 주민번호 뒤 칸', () => {
    const doc = '<table><tr><th>성명</th><th>주민등록번호</th><th></th><th></th></tr><tr><td>김가온</td><td>900101</td><td>-</td><td>1234567</td></tr></table>';
    expect(restoreWith(maskTable(doc), maskForCloud(doc))).toBe(doc);
  });

  it('모델이 쓴 자리표시(앞 낱말이 다름)는 그대로 둔다', () => {
    expect(restoreWith(maskTable(roster), '참석 인원 ●●●●명')).toBe('참석 인원 ●●●●명');
  });
});

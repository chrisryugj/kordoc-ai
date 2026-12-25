/** 97차 k43: 지역번호 없이 적은 전화의 가린 꼴("●●●●-5678")은 지역번호·휴대전화 앞자리가 붙은 번호의 가린 꼴("010-●●●●-5678")의 뒷부분과 같다.
 *  끝 네 자리가 같은 휴대전화가 둘이면 그 꼴은 되돌리지 않고 알리기로 했는데(어느 번호인지 모른다), 9회차부터 같은 끝자리의 사무실 번호가 문서에 있으면
 *  그 뒷부분에 사무실 번호가 들어가 "010-2345-5678" 이라는 없는 번호가 되고 알림도 없었다. 사무실 전화(국번부터)와 휴대전화가 든 명부의 가린 글을 그대로
 *  실어 온 답을 되돌려 보면 300명 명부는 100번 가운데 14번, 1,000명 명부는 늘 틀린 번호가 들어갔다 */
import { describe, it, expect } from 'vitest';
import { ambiguousMasks, maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';

describe('되돌리기: 끝 네 자리가 같은 지역번호 없는 전화와 앞자리 있는 전화', () => {
  const three = '김가온 010-1234-5678\n이가람 010-4321-5678\n총무과 ☎2345-5678';

  it('되돌릴 수 없는 휴대전화의 뒷부분을 다른 번호로 채우지 않는다', () => {
    expect(maskForCloud(three)).toBe('김가온 010-●●●●-5678\n이가람 010-●●●●-5678\n총무과 ☎●●●●-5678');
    const table = maskTable(three);
    for (const a of ['연락처: 010-●●●●-5678 (휴대전화)', '박다온 010-●●●●-5678', '총무과 010-●●●●-5678']) expect(restoreWith(table, a), a).toBe(a);
    // 이름이 옆에 있으면 그 사람의 번호다 (100차 k01)
    expect(restoreWith(table, '김가온 010-●●●●-5678\n| 이가람 | 010-●●●●-5678 |')).toBe('김가온 010-1234-5678\n| 이가람 | 010-4321-5678 |');
    // 답에 ● 가 남으므로 되돌리지 못했다고 알린다 (ask 의 unresolved 가 이 꼴을 본다)
    expect(ambiguousMasks(three)).toEqual(['010-●●●●-5678']);
    // 앞자리 없이 적힌 자리는 사무실 번호다
    expect(restoreWith(table, '총무과 ☎●●●●-5678, 총무과(●●●●-5678)')).toBe('총무과 ☎2345-5678, 총무과(2345-5678)');
  });

  it('모델이 지역번호를 달리 적은 자리에도 다른 번호를 넣지 않는다', () => {
    const two = '대표 02-2345-7240, 직통 ☎3456-7240';
    const table = maskTable(two);
    expect(restoreWith(table, '대표 02-●●●●-7240, 직통 ●●●●-7240')).toBe('대표 02-2345-7240, 직통 3456-7240');
    for (const a of ['대표 (02)●●●●-7240', '대표 02) ●●●●-7240', '대표 02 ●●●●-7240', '대표 02.●●●●-7240', '| 대표 | 02 | ●●●●-7240 |', '<td>02</td><td>●●●●-7240</td>']) expect(restoreWith(table, a), a).toBe(a);
    const cc = maskTable('대표 +82-2-2345-7240, 직통 ☎3456-7240, 안심번호 0507-1234-5678, 총무과 ☎450-5678, 팀장 ☎2345-5678');
    for (const a of ['대표 02-●●●●-7240', '대표 +82 2 ●●●●-7240', '안심번호 0507 ●●●●-5678', '안심번호 (0507)●●●●-5678']) expect(restoreWith(cc, a), a).toBe(a);
  });

  it('모델이 앞자리를 국제 표기로 바꾸거나 굵게 적거나 구분자를 바꿔도 같다', () => {
    const table = maskTable(three);
    for (const a of ['Kim +82-10-●●●●-5678', 'Kim +82 10 ●●●●-5678', 'Kim (+82) 10-●●●●-5678', '**010**-●●●●-5678', '010/●●●●-5678', '（010）●●●●-5678', '010, ●●●●-5678']) expect(restoreWith(table, a), a).toBe(a);
    const dots = maskTable('김가온 010.1234.5678\n이가람 010.4321.5678\n총무과 ☎2345-5678');
    expect(restoreWith(dots, '김가온 010-●●●●-5678, 총무과 ●●●●-5678')).toBe('김가온 010-●●●●-5678, 총무과 2345-5678');
  });

  it('앞의 수가 그 앞자리가 아니면 되돌린다: 번호 매긴 줄, 시각, 호실·연도·금액 칸, 모델이 보탠 맞는 지역번호', () => {
    const table = maskTable(three);
    for (const [a, want] of [['| 2010 | ●●●●-5678 |', '| 2010 | 2345-5678 |'], ['| 3,010 | ●●●●-5678 |', '| 3,010 | 2345-5678 |'], ['1010 ●●●●-5678', '1010 2345-5678']]) expect(restoreWith(table, a), a).toBe(want);
    expect(restoreWith(maskTable('대표 02-2345-7240, 직통 ☎3456-7240'), '| 102 | ●●●●-7240 |')).toBe('| 102 | 3456-7240 |');
    expect(restoreWith(table, '01. ●●●●-5678')).toBe('01. 2345-5678');
    expect(restoreWith(table, '09:00 ●●●●-5678')).toBe('09:00 2345-5678');
    expect(restoreWith(table, '총무과 02-●●●●-5678')).toBe('총무과 02-2345-5678');
  });

  it('계좌번호처럼 더 긴 가린 번호의 가운데에는 넣지 않는다', () => {
    const src = '계좌번호 110-123-010199\n계좌번호 110-456-010199\n총무과 ☎450-0101';
    const table = maskTable(src);
    const sent = maskForCloud(src);
    expect(sent).toContain('☎●●●-0101');
    // 가린 꼴이 같은 두 계좌는 되돌릴 수 없는 채로 남고, 전화 번호가 섞여 들어가지 않는다
    const back = restoreWith(table, sent);
    expect(back.split('\n').slice(0, 2)).toEqual(sent.split('\n').slice(0, 2));
    expect(back.split('\n')[2]).toBe('총무과 ☎450-0101');
  });

  it('끝자리가 겹치지 않으면 전처럼 되돌린다: 모델이 지역번호를 보태 적은 것, 괄호 지역번호 뒤, 같은 번호를 두 꼴로 적은 것', () => {
    expect(restoreWith(maskTable('과장 ☎2345-7240, 대표 02-2345-7000'), '과장 02-●●●●-7240')).toBe('과장 02-2345-7240');
    expect(restoreWith(maskTable('TEL (02)2345-7521-3'), 'TEL (02)●●●●-7521-3')).toBe('TEL (02)2345-7521-3');
    const both = maskTable('대표 02-2345-7240 (구내 2345-7240), 전화 2345-7240');
    expect(restoreWith(both, '대표 (02)●●●●-7240, 전화 ●●●●-7240')).toBe('대표 (02)2345-7240, 전화 2345-7240');
  });

  it('보낸 글을 그대로 실어 온 답은 모두 되돌린다(되돌릴 수 없는 것만 남는다)', () => {
    const src = '과장 ☎2345-7240 / 팀장 ☎450-7114, 대표 02-3456-7240, 휴대전화 010-2222-7114';
    expect(restoreWith(maskTable(src), maskForCloud(src))).toBe(src);
    expect(restoreWith(maskTable(three), maskForCloud(three))).toBe(three);
  });
});

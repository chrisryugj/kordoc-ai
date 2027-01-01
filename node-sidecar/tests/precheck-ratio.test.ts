/** 결재 전 점검: 글과 표의 비율·증감을 다시 셈한다. 알 수 없는 셈은 말하지 않는다 */

import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';
import { ratioFindings, tableRatioFindings } from '../src/core/gongmun/ratio.js';

const says = (text: string) => ratioFindings(text).map((f) => f.message);
const table = (rows: string[][]) => rows.map((r, i) => `| ${r.join(' | ')} |${i ? '' : `\n|${r.map(() => '---').join('|')}|`}`).join('\n');
const inTable = (rows: string[][]) => tableRatioFindings([], table(rows)).map((f) => f.message);

describe('글 속 비율', () => {
  it('틀린 비율은 바르게 셈한 값과 함께 알린다', () => {
    expect(says('응답자 200명 중 만족 150명(70%)')[0]).toContain('75.0%인데 70%로');
    expect(says('화재 926건 중 490건이 누전 등 전기적 요인(43%)에 의한 것')[0]).toContain('52.9%인데 43%로');
    expect(says('신청 150명/200명(70%)')).toHaveLength(1);
    expect(says('예산 1억 2천만원 중 6천만원(40%) 집행')[0]).toContain('50.0%');
  });

  it('같은 문장에 이어 적은 비율도 같은 기준으로 본다', () => {
    const f = ratioFindings('응답자 200명 중 만족 150명(75%), 불만족 50명(35%)');
    expect(f).toHaveLength(1);
    expect(f[0].excerpt).toBe('50명(35%)');
    expect(says('300명 중 남 120명(40%), 이 중 청년 60명(50%)')).toEqual([]);
  });

  it('반올림하거나 버린 끝자리는 맞는 값이다', () => {
    for (const t of ['30명 중 20명(66%)', '30명 중 20명(67%)', '30명 중 20명(66.6%)', '전체 4,965건 중 **4,401건**(88.6%)', '총 3.5억원 중 1.2억원(34%)']) expect(says(t)).toEqual([]);
  });

  it('증가율과 감소율', () => {
    expect(says('참석자 100명에서 120명으로 25% 증가')[0]).toContain('20.0% 증가인데 25% 증가로');
    expect(says('민원 100건 → 80건(20% 증가)')[0]).toContain('20.0% 감소인데 20% 증가로');
    expect(says('보증 확대(14.3조원 → 17.6조원, 23%↑), 민원 100건 → 80건(20% 감소)')).toEqual([]);
  });

  it('어림수·다른 기준·단위가 다른 수는 견주지 않는다', () => {
    for (const t of ['약 200명 중 150명(70%)', '20명 중 15명(전년 대비 90%)', '1\\~2시간 → 1시간(50%↓)', '20개소 중 15명(50%)', '2026년 중 15명(75%)', '50명 중 목표 대비 30명(80%)']) expect(says(t)).toEqual([]);
  });
});

describe('표의 비율·증감 열', () => {
  it('다른 줄과 같은 셈에서 어긋난 줄만 알린다', () => {
    const rows = [['구분', '예산액', '집행액', '집행률'], ['가', '1,000', '500', '50.0%'], ['나', '2,000', '500', '25.0%'], ['다', '400', '300', '75.0%'], ['라', '800', '200', '35.0%'], ['마', '300', '100', '33.3%']];
    const f = inTable(rows);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain('라 줄 집행률 칸이 35.0%인데, 다른 줄의 계산(집행액 ÷ 예산액)으로는 25.0%');
    expect(inTable(rows.map((r) => (r[0] === '라' ? [...r.slice(0, 3), '25.0%'] : r)))).toEqual([]);
  });

  it('합계에 견준 비중과 앞뒤 해의 증감', () => {
    expect(inTable([['구분', '인원(명)', '비율(%)'], ['가', '30', '30.0'], ['나', '20', '20.0'], ['다', '40', '45.0'], ['라', '10', '10.0'], ['계', '100', '100']])[0]).toContain('40.0%');
    expect(inTable([['구분', '2025년', '2026년', '증감'], ['가', '1,000', '1,500', '500'], ['나', '2,000', '1,500', '△500'], ['다', '400', '300', '△100'], ['라', '800', '200', '△500'], ['마', '300', '100', '△200']])[0]).toContain('(2026년 - 2025년)으로는 △600');
  });

  it('앞 해의 값이 표에 없는 증감률과 반올림한 통계는 헛지적이 없다', () => {
    expect(inTable([['산업', '2026년', '증감', '증감률'], ['제조업', '3,770', '14', '0.4'], ['건설업', '1,402', '3', '0.2'], ['보건업', '2,604', '113', '4.5'], ['운수업', '807', '9', '1.1'], ['금융업', '895', '27', '3.1']])).toEqual([]);
    expect(inTable([['시도', '2025년(A)', '2026년(B)', '증감률'], ['서울', '141', '122', '-13.5'], ['전남', '142,402', '143,618', '0.9'], ['경남', '60,100', '61,302', '2.0'], ['경북', '90,000', '88,200', '-2.0'], ['제주', '4', '5', '16.3']])).toEqual([]);
  });

  it('무엇으로 셈했는지 알 수 없는 열은 말하지 않는다', () => {
    expect(inTable([['구분', '가', '나', '이용률'], ['ㄱ', '10', '20', '61.0'], ['ㄴ', '30', '70', '12.5'], ['ㄷ', '50', '90', '88.0'], ['ㄹ', '20', '60', '45.2'], ['ㅁ', '15', '35', '70.1']])).toEqual([]);
  });
});

it('결재 전 점검 결과에 함께 나온다', async () => {
  const env = setupEnv();
  const path = join(env.work, '비율.md');
  writeFileSync(path, '# 만족도 조사 결과\n\n- 응답자 200명 중 만족 150명(70%)\n');
  const r = await call('precheck', { path });
  expect(r.checked).toContain('비율·증감');
  expect(r.items.find((f: { rule: string }) => f.rule === 'RATIO_MISMATCH')).toMatchObject({ severity: 'warning', category: '비율·증감', excerpt: '200명 중 만족 150명(70%)' });
}, 30_000);

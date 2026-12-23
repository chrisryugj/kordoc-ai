/** 줄바꿈을 넘어 한 걸림이 된 주소의 되돌리기 — 주소 뒤 글 판정(detailAfter)이 칸 안 줄바꿈·실제 줄바꿈을 넘으면서 주소 한 곳의 가린 꼴에
 *  줄바꿈이 든다("●●● ●●●<br>●●●● ●●●●●"). 외부 AI 가 그 주소를 문장에 한 줄로 옮겨 적으면("●●● ●●● ●●●● ●●●●●") 대응표에 그 꼴이 없어
 *  되돌리지 못하고 ● 가 남았다 (r97 6회차) */

import { describe, it, expect } from 'vitest';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';

const R = '서울특별시 광진구 자양로 117';
const F = '가온시 한빛로 123';

describe('줄바꿈을 넘어 걸린 주소를 답이 한 줄로 옮겨 적어도 되돌린다', () => {
  const tails = ['101동 1004호', '(자양동, 광진아파트)', '(자양동, 광진아파트) 101동 1004호', '광진아파트 101동 1004호', '가동 3층'];
  const seps = ['<br>', ',<br>', '\n', ' <br/> '];
  it.each(tails)('%s', (tail) => {
    for (const sep of seps) {
      const base = R;
      const src = sep.includes('\n') ? `신청인 주소: ${base}${sep}${tail}\n연락처: 없음` : `| 성명 | 주소 |\n| --- | --- |\n| 김가온 | ${base}${sep}${tail} |`;
      const out = maskForCloud(src);
      const table = maskTable(src);
      // 가린 글을 그대로 실어 온 답은 전처럼 원문 그대로
      expect(restoreWith(table, out), src).toBe(src);
      // 한 줄로 옮겨 적은 답
      const head = base.slice(0, base.lastIndexOf(' ', base.lastIndexOf(' ') - 1));
      const from = out.indexOf(head);
      const masked = out.slice(from, sep.includes('\n') ? out.indexOf('\n연락처') : out.lastIndexOf(' |'));
      expect(masked).toContain('●');
      const comma = sep.includes(',') ? ',' : '';
      expect(restoreWith(table, `김가온 님의 주소는 ${masked.replace(/\s*(?:<br\s*\/?>|\n)\s*/g, ' ')}입니다.`), `${base}${sep}${tail}`).toBe(`김가온 님의 주소는 ${base}${comma} ${tail}입니다.`);
    }
  });

  it('한 줄로 옮긴 꼴이 다른 주소의 가린 꼴과 같으면 그 주소의 것이다', () => {
    const src = `| 성명 | 주소 |\n| --- | --- |\n| 김가온 | ${R}<br>101동 1004호 |\n| 이나래 | 서울특별시 광진구 구의로 118 102동 1005호 |`;
    const table = maskTable(src);
    expect(restoreWith(table, '이나래: 서울특별시 광진구 ●●● ●●● ●●●● ●●●●●')).toBe('이나래: 서울특별시 광진구 구의로 118 102동 1005호');
    expect(restoreWith(table, maskForCloud(src))).toBe(src);
  });

  it('한 줄로 옮긴 꼴이 다른 주소의 가린 꼴 뒷부분과 같으면 넣지 않는다 (그 주소 자리에 이 주소가 들어간다)', () => {
    const src = `| 성명 | 주소 |\n| --- | --- |\n| 김가온 | ${F}<br>101동 1004호 |\n| 이나래 | 서울특별시 광진구 구의로 118 102동 1005호 |\n| 박하늘 | 서울특별시 광진구 능동로 120 301동 1202호 |`;
    const table = maskTable(src);
    const back = restoreWith(table, maskForCloud(src));
    expect(back).toContain(`${F}<br>101동 1004호`);
    expect(back).not.toMatch(/광진구 한빛로/);
    // 꼴이 같은 광진구 두 주소는 전처럼 되돌리지 못한 채로
    expect(back).toContain('| 이나래 | 서울특별시 광진구 ●●● ●●● ●●●● ●●●●● |');
    const one = `| 성명 | 주소 |\n| --- | --- |\n| 김가온 | ${F}<br>101동 1004호 |\n| 이나래 | 서울특별시 광진구 구의로 118 102동 1005호 |`;
    expect(restoreWith(maskTable(one), '이나래: 서울 광진구 ●●● ●●● ●●●● ●●●●●')).not.toMatch(/한빛로/);
  });

  it('견줄 주소도 줄바꿈이 들었으면 한 줄로 편 꼴끼리 견준다', () => {
    const src = `| 성명 | 주소 |\n| --- | --- |\n| 김가온 | ${F}<br>101동 1004호 |\n| 이나래 | 서울특별시 광진구 구의로 118<br>102동 1005호 |\n| 박하늘 | 서울특별시 광진구 능동로 120<br>301동 1202호 |`;
    expect(restoreWith(maskTable(src), '이나래 님은 서울특별시 광진구 ●●● ●●● ●●●● ●●●●● 에 삽니다')).not.toMatch(/한빛로/);
    const one = `| 성명 | 주소 |\n| --- | --- |\n| 김가온 | ${F}<br>101동 1004호 |\n| 이나래 | 서울특별시 광진구 구의로 118<br>102동 1005호 |`;
    expect(restoreWith(maskTable(one), '이나래: 서울 광진구 ●●● ●●● ●●●● ●●●●●')).not.toMatch(/한빛로/);
  });

  it('시·구 이름이 없는 가린 꼴(앱 규칙만 잡는 주소)은 한 줄 꼴을 넣지 않는다: 답의 어느 ● 덩이에나 맞는다', () => {
    const src = `| 성명 | 주소 |\n| --- | --- |\n| 김가온 | ${F},<br>101동 1004호 |\n| 이나래 | 나래군 중앙로 456, 202동 3003호 |`;
    const table = maskTable(src);
    expect(restoreWith(table, maskForCloud(src))).toBe(src);
    expect(restoreWith(table, '새 주소 칸에는 ●●● ●●●, ●●●● ●●●●● 처럼 적습니다')).not.toMatch(/한빛로/);
    expect(restoreWith(table, '김가온: 가온시 ●●● ●●● ●●●● ●●●●●')).not.toMatch(/한빛로/);
  });

  it('한 줄로 옮긴 꼴이 두 주소에서 나오면 되돌리지 않는다', () => {
    const src = `| 성명 | 주소 |\n| --- | --- |\n| 김가온 | ${R}<br>101동 1004호 |\n| 이나래 | 서울특별시 광진구 구의로 118<br>102동 1005호 |`;
    expect(restoreWith(maskTable(src), '서울특별시 광진구 ●●● ●●● ●●●● ●●●●●')).toBe('서울특별시 광진구 ●●● ●●● ●●●● ●●●●●');
  });
});

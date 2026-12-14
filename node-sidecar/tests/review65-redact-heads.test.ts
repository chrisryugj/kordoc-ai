/** 65차 리뷰: 표 맨 윗줄이 제목이거나 머리가 두 줄이면 열 머리를 몰라 전화·카드·주민 열이 그대로 나갔다 */

import { describe, it, expect } from 'vitest';
import { maskForCloud } from '../src/infra/llm/index.js';

const ROWS = [['김가온', '1023456789', '9411123412341234'], ['이나래', '1098765432', '9411123412345555']];
const gfm = (rows: string[][]) => [rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map((r) => `| ${r.join(' | ')} |`).join('\n');
const html = (head: string, rows: string[][]) => `<table>\n${head}\n${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('\n')}\n</table>`;
const kept = (t: string) => ROWS.flatMap((r) => r.slice(1)).filter((v) => maskForCloud(t).includes(v));

describe('열 머리가 첫 줄이 아닌 표', () => {
  it('마크다운 표: 맨 윗줄 제목, 제목과 빈 줄, 두 줄 머리', () => {
    const head = ['성명', '연락처', '카드번호'];
    expect(kept(gfm([head, ...ROWS]))).toEqual([]);
    expect(kept(gfm([['강사 명부', '', ''], head, ...ROWS]))).toEqual([]);
    expect(kept(gfm([['강사 명부', '', ''], ['', '', ''], ['', '', '2026. 12. 1. 현재'], head, ...ROWS]))).toEqual([]);
    expect(kept(gfm([['성명', '지급 정보', ''], ['', '연락처', '카드번호'], ...ROWS]))).toEqual([]);
  });

  it('HTML 표: 합친 제목 줄과 두 줄 머리', () => {
    expect(kept(html('<tr><th colspan="3">강사 명부</th></tr>\n<tr><td>성명</td><td>연락처</td><td>카드번호</td></tr>', ROWS))).toEqual([]);
    expect(kept(html('<tr><th rowspan="2">성명</th><th colspan="2">지급 정보</th></tr>\n<tr><td>연락처</td><td>카드번호</td></tr>', ROWS))).toEqual([]);
  });

  it('제목에 든 말이나 값은 열 머리가 아니다: 금액·건수 열은 그대로', () => {
    const t = gfm([['비상 연락처 및 사업비', '', ''], ['부서', '사업비', '전화 상담 건수'], ['총무과', '1023456789', '1098765432']]);
    expect(maskForCloud(t)).toBe(t);
    // 첫 줄부터 값인 표: 첫 줄 머리를 값 줄이 덮지 않는다
    expect(maskForCloud(gfm([['연락처', ''], ['1023456789', '김가온'], ['1098765432', '이나래']]))).not.toMatch(/1023456789|1098765432/);
  });

  it('첫 줄 머리로 가려지던 열은 아랫줄의 빈 값·날짜·소계가 있어도 그대로 가린다', () => {
    const none = ['이나래', '없음', '없음'];
    // 머리에 날짜가 들면 첫 줄을 머리로 안 보아, 번호가 없는 사람 줄이 열 머리를 덮었다
    expect(kept(gfm([['성명', '연락처', '카드번호(2026. 12. 14. 기준)'], none, ...ROWS]))).toEqual([]);
    expect(kept(gfm([['성명', '연락처', '카드'], ROWS[0], ['소계', '건수', '2'], ROWS[1]]))).toEqual([]);
    expect(maskForCloud(gfm([['', '연락처', ''], none, ...ROWS]))).not.toMatch(/1023456789|1098765432/);
    expect(kept(html('<tr><th>성명</th><th>연락처</th><th>카드번호(2026. 12. 14.)</th></tr>', [none, ...ROWS]))).toEqual([]);
  });

  it('제목 줄에 담당·단위가 따로 적혔거나 머리에 날짜가 있어도 그 아랫줄의 열 이름을 본다', () => {
    const title = ['강사 명부', '', '(단위: 명)'];
    for (const head of [['성명', '연락처 1', '카드번호 *'], ['성명', '휴대폰 또는 자택', '카드번호(2026. 12. 14.)']]) {
      expect(kept(gfm([title, head, ...ROWS]))).toEqual([]);
      expect(kept(gfm([['강사 명부', '', ''], head, ...ROWS]))).toEqual([]);
    }
  });
});

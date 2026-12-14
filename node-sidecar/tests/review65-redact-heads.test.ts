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
});

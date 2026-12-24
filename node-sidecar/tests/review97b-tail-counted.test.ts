/** 괄호 뒤 상세주소 늘림(r97)의 과잉 가림 — 주소 괄호 뒤의 세는 말·안건 번호("2호 서식"·"1호 안건"·"300호 규모")까지 주소로 가려
 *  외부 AI 로 보내는 글과 가린 사본의 뜻이 달라졌다 (r97 2회차) */

import { describe, it, expect } from 'vitest';
import { maskForCloud } from '../src/infra/llm/index.js';
import { detailAfter, redactMarkdown } from '../src/core/redact/rules.js';

const BASE = '서울특별시 광진구 자양로 117 (자양동, 광진아파트)';

describe('주소 괄호 뒤의 세는 말·안건 번호는 주소가 아니다', () => {
  it('외부 AI 로 보낼 글에 그대로 남는다', () => {
    for (const tail of [' 2호 서식', ' 1호 안건을 상정', ' 300호 규모의 공동주택', ' 5호 이상', ' 1,200호 공급', ' 공동 1호 안건', ' 1동 2층 규모']) {
      expect(maskForCloud(`${BASE}${tail}`), tail).toContain(tail.trim());
    }
    // 같은 줄에 바로 이어 적은 호는 엔진(kordoc 4.26.11)이 상세주소로 보아 가린다. 우리 규칙은 그대로 둔다
    for (const tail of [' 2호 태풍', ' 1호 법정', ' 500호 건설', ' 제3호']) expect(detailAfter(`${BASE}${tail}`, BASE.length), tail).toBeUndefined();
    expect(maskForCloud(`| 회의 | ${BASE}<br>2호 안건 심의 |`)).toContain('2호 안건');
    expect(redactMarkdown(`${BASE} 2호 서식`, { rules: ['address'] }).text).toContain('2호 서식');
  });

  it('상세주소는 전처럼 가린다', () => {
    for (const [tail, secret] of [
      [' 101동 1004호', '1004호'], [' 1004호', '1004호'], [' 5층 502호', '502호'], [' 가동 201호', '201호'], [' B01호', 'B01호'], [' 101동', '101동'],
      [' 1004호에 거주', '1004호'], [' 101동 2호', '2호'], [' 3층 2호', '2호'], [' 2호', '2호'], [' 2호, 홍길동', '2호'], [' 302호 규격 봉투', '302호'],
    ] as const) expect(maskForCloud(`주소: ${BASE}${tail}`), tail).not.toContain(secret);
    expect(maskForCloud(`| 주소 | ${BASE}<br>2호 |`)).not.toContain('2호');
  });

  it('칸 경계는 넘지 않는다', () => {
    expect(maskForCloud(`| ${BASE} | 101동 1004호 |`)).toContain('101동 1004호');
    expect(maskForCloud(`<table><tr><td>${BASE}</td><td>1004호</td></tr></table>`)).toContain('1004호');
  });

  it('주소 다음 줄의 동·호는 상세주소다 (5회차: 길마다 달랐던 판정을 하나로. 쪽 글·쉼표로 끝난 주소 다음 줄은 전에도 가렸다)', () => {
    expect(redactMarkdown(`${BASE}\n101동 1004호`, { rules: ['address'] }).text).not.toContain('1004호');
    expect(redactMarkdown(`${BASE}\n2호 서식`, { rules: ['address'] }).text).toContain('2호 서식');
  });
});

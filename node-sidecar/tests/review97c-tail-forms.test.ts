/** 괄호 뒤 상세주소(r97)가 놓치는 꼴 — 2회차에 호만 홀로 적힌 것을 좁히며 남은 빈틈과 처음부터 보지 않던 꼴.
 *  "… (자양동, 광진아파트) 제101동 제1004호"(등기·계약서 표기)·"나동 3층"·"상가동 105호"·"(자양동) 광진오피스텔 1004호"·"101-1004"·
 *  문장 가운데의 "12호에 거주" 가 외부 AI 로 그대로 나가고 가린 사본에도 남았다 (r97 3회차) */

import { describe, it, expect } from 'vitest';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';
import { missedAddressHits, redactMarkdown } from '../src/core/redact/rules.js';

const BASE = '서울특별시 광진구 자양로 117 (자양동, 광진아파트)';
const SHORT = '서울특별시 광진구 자양로 117 (자양동)';

describe('괄호 참고항목 뒤 상세주소의 여러 꼴', () => {
  const leaks: Array<[string, string, string]> = [
    [BASE, ' 제101동 제1004호', '1004'],
    [BASE, ' 제101동 제10층 제1004호', '1004'],
    [BASE, ' 제3층 제301호', '301'],
    [BASE, ' 나동 3층', '나동'],
    [BASE, ' 101동 지하 1층', '101동'],
    [BASE, ' 지층 1호', '1호'],
    [BASE, ' 상가동 105호', '105'],
    [BASE, ' 12호에 거주하는 신청인', '12호'],
    [BASE, ' 12호로 전입', '12호'],
    [BASE, ' 3호 거주', '3호'],
    [BASE, ' 105동에 거주', '105동'],
    [BASE, ' 101-1004', '1004'],
    [BASE, ', 3-201', '201'],
    [SHORT, ' 광진오피스텔 1004호', '오피스텔'],
    [SHORT, ' 광진빌딩 3층 301호', '빌딩'],
    [SHORT, ' 한빛타워 B동 1203호에 거주', '1203'],
    [SHORT, ' 광진주택 301호', '301'],
    // 6회차: 두세 낱말 건물 이름
    [SHORT, ' 자양현대 6차 101동 1004호', '1004'],
    [SHORT, ' 광진 한빛마을 2단지 203동 1501호', '1501'],
  ];

  it.each(leaks)('%s%s', (base, tail, secret) => {
    const src = `주소: ${base}${tail}`;
    const out = maskForCloud(src);
    expect(out).not.toContain(secret);
    // 한 주소 = 한 걸림: 되돌리면 원래 글
    expect(restoreWith(maskTable(src), out)).toBe(src);
    // 가린 사본(엔진이 괄호까지 가린 글)의 손질도 같은 자리를 찾는다
    const copy = redactMarkdown(`주소: ${base}`, { rules: ['address'] }).text + tail;
    const left = missedAddressHits(copy).filter((h) => h.tail).map((h) => copy.slice(h.index, h.index + h.length)).join(' ');
    expect(left).toContain(secret);
  });

  it('주소 뒤의 다른 글은 그대로 둔다', () => {
    for (const tail of [
      ' 2호 서식', ' 1호 안건을 상정', ' 2호에 따라 처리', ' 1호로 상정', ' 제2호 의안', ' 제123호 고시', ' 300호 규모의 공동주택', ' 공동주택 300호 규모', ' 임대주택 1,200호 공급',
      ' 의안 123호', ' 고시 제2026-15호', ' 별지 2호 서식', ' 공동 1호 안건', ' 1동 2층 규모', ' 3동 주민센터', ' 2층 대회의실', ' 2026-10-05', ' 10-12시 운영', ' 3-2',
      ' 14:00-16:00', ' 가동 준비', ' 5개동 300호', ', 공동주택 300호', ' 임대주택 120호',
      // 4회차: 건물 이름 자리의 집 수·범위·번호 이름표 낱말, 연도 범위
      ' 일대 300호를 철거', ' 일원 350호를 정비', ' 주택 300호를 매입', ' 전체 120호', ' 세대수 300호', ' 2025년 120호 준공', ' 등기번호 12345호', ' 허가번호 123호', ' 접수 1234호', ' 2025-2026',
    ]) {
      expect(maskForCloud(`${BASE}${tail}`), tail).toContain(tail.trim());
      expect(maskForCloud(`${SHORT}${tail}`), tail).toContain(tail.trim());
    }
  });
});

/** 전각 숫자 가림의 글자 자리 — 반각으로 바꾼 글(narrow)에서 찾은 자리를 원래 글에 쓰므로, 폭 없는 글자 빼기·그림 표지 바꾸기·
 *  갈린 줄 붙이기·두 칸짜리 글자가 섞여도 보낸 글(text)·대응표 원문(source)·걸린 자리(hits)가 서로 맞아야 한다 (r97 2회차 검증) */

import { describe, it, expect } from 'vitest';
import { redactForCloud } from '../src/core/redact/rules.js';
import { DEFAULT_REDACT_RULES } from 'kordoc';

const RULES = [...DEFAULT_REDACT_RULES, 'address' as const];

describe('전각 숫자 가림: 보낸 글·원문·걸린 자리가 서로 맞는다', () => {
  const cases: Array<[string, string[]]> = [
    ['연락처 ０１０-１２\u200b３４-\n５６７８ 끝', ['１２３４']],
    ['![](data:image/png;base64,AAAA) 😀 ０１０-１２３４-\n５６７８ 그리고\n\n| 주민등록번호 😀 | ８００１０１ | - | １２３４５６０ |', ['１２３４-', '１２３４５６０']],
    ['Tel０１０-１２３４-５６７８ 신청서_홍길동_９００１０１-１２３４５６７.hwpx', ['１２３４-', '１２３４５６７']],
    ['전화 ⓪①⓪-１２３４-５６７８ / 차량번호 １２가 ３４５６', ['１２３４', '３４５６']],
    [JSON.stringify({ cells: [['성명 😀', '주민등록번호', null, null], ['홍길동', '８００１０１', '-', '１２３４５６０']] }), ['１２３４５６０']],
    ['😀\u200b 주소: 가온시 한빛로 １２３, １０１동 １００４호 / 010－1234－<br>5678', ['한빛로', '１００４호', '1234']],
  ];

  it.each(cases)('%s', (input, secrets) => {
    const r = redactForCloud(input, { rules: RULES });
    for (const s of secrets) expect(r.text, s).not.toContain(s);
    expect(r.text.length).toBe(r.source.length);
    // 가리지 않은 글자는 원문 그대로
    for (let i = 0; i < r.text.length; i++) if (r.text[i] !== '●') expect(r.text[i], `@${i}`).toBe(r.source[i]);
    // 걸린 자리의 보낸 글이 그 걸림의 가린 꼴이고, 걸림마다 가린 글자가 있다
    expect(r.hits.length).toBeGreaterThan(0);
    for (const h of r.hits) {
      expect(h.masked.length).toBe(h.length);
      expect(r.text.slice(h.index, h.index + h.length)).toBe(h.masked);
      expect(h.masked).toContain('●');
    }
  });
});

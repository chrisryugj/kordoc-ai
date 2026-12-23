/** 전각 글을 반각으로 바꿔 보는 가림(narrow, r97 1·2회차)의 과잉 검증 — 번호가 아닌 전각 글(점수·날짜 범위·수식·일련번호·통계 표)이
 *  번호로 가려지지 않고, 전각으로 쓴 글과 반각으로 쓴 같은 글이 같은 자리를 가리며, 번호가 아닌 반각 글은 그대로 나가는지 (r97 3회차 검증) */

import { describe, it, expect } from 'vitest';
import { DEFAULT_REDACT_RULES } from 'kordoc';
import { redactForCloud } from '../src/core/redact/rules.js';

const RULES = [...DEFAULT_REDACT_RULES, 'address' as const];
const half = (s: string) => s.replace(/[０-９－　．：～，＝]/g, (c) => (c === '　' ? ' ' : String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
const mask = (s: string) => redactForCloud(s, { rules: RULES });

describe('번호가 아닌 전각 글은 가리지 않는다', () => {
  const plain = [
    '점수 ３－２ 로 승리', '기간 ２０２６－１０－０１ ～ ２０２６－１０－０５', '１０－３＝７', '문서번호 총무과－１２３４', '일련번호 ２０２６－００１２３４',
    '접수번호 ００１－２３４５－６７８９', '관리번호 １２３４－５６７８－９０１２', '제２０２６－１２３４호', '우편번호 ０４９００', '예산 １，２３４，５６７천원',
    '３층　３０１호 회의실', '１２３４　５６７８', '２０２６　１２３４', '시간 １４：００－１６：００', '면적 １２３－４５㎡', '도로명 한빛로 １２３－４ 일대 정비',
    '가온시 한빛로 １２３명 참석', '가온시 추가로 １０일 연장', '１차 ０１０　２차 １２３４　３차 ５６７８',
    '| 구분 | ２０２４ | ２０２５ |\n| --- | --- | --- |\n| 건수 | １２３４ | ５６７８ |\n| 증감 | － | －２２４ |',
    '| 순번 | 점수 |\n| --- | --- |\n| １ | ３－２ |\n| ２ | １０－８ |',
    '| 연도 | ２０２４ | － | ２０２５ |',
  ];

  it.each(plain)('%s', (s) => {
    expect(mask(s).text).toBe(s);
    expect(mask(s).hits).toEqual([]);
    // 반각으로 쓴 같은 글도 한 글자도 바뀌지 않는다
    expect(mask(half(s)).text).toBe(half(s));
  });
});

describe('전각으로 쓴 글과 반각으로 쓴 같은 글은 같은 자리를 가린다', () => {
  const numbers = [
    '| ９００１０１ | － | １２３４５６７ |', '전화　０２－４５０－７１１４', '| ０１０ | １２３４ | ５６７８ |', '| 010 | － | 1234 | － | 5678 |',
    '담당 ０１０－１２３４－５６７８ / 주민등록번호 ９００１０１－１２３４５６７', '주소: 가온시 한빛로 １２３, 제１０１동 제１００４호',
    '서울특별시 광진구 자양로 １１７ (자양동, 광진아파트) １０１－１００４',
  ];

  it.each(numbers)('%s', (s) => {
    const wide = mask(s);
    const narrow = mask(half(s));
    expect(wide.hits.length).toBeGreaterThan(0);
    expect(half(wide.text)).toBe(narrow.text);
    expect(wide.hits.map((h) => [h.rule, h.index, h.length])).toEqual(narrow.hits.map((h) => [h.rule, h.index, h.length]));
    // 가리지 않은 글자는 원래 글자(전각) 그대로
    for (let i = 0; i < wide.text.length; i++) if (wide.text[i] !== '●') expect(wide.text[i]).toBe(wide.source[i]);
  });
});

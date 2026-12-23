/** 주소 규칙의 세 빈틈 — 5회차의 판정 한 벌(detailAfter)을 꼴 표(가려야 하는 꼴·가리면 안 되는 꼴)로 네 길에 돌려 찾은 것 (r97 6회차).
 *  1. 엔진이 못 잡는 주소(가상의 시 등)는 번지 뒤 낱말의 첫 글자가 세는 말(대·세·주·일·회·부·원·장…)과 같으면 주소가 통째로 빠졌다:
 *     "가온시 한빛로 123 대표자 홍길동"·"… 123 세대주"·"… 123 주민센터", 다음 줄이 "일시"·"대표" 인 주소.
 *  2. 건물 이름이 두 낱말이면("자양현대 6차 101동 1004호") 동·호까지 그대로 나갔다.
 *  (주소 바로 뒤의 수를 적은 괄호 "(정원 200명)" 은 그대로 가린다: 가르면 "(한빛아파트 300세대)" 의 건물 이름이 나간다) */

import { describe, it, expect } from 'vitest';
import { redactMarkdown as engine } from 'kordoc';
import { missedAddressHits, redactForCloud, redactMarkdownCells, redactText } from '../src/core/redact/rules.js';
import { maskTable, restoreWith } from '../src/infra/llm/index.js';

const rules = ['address'] as const;
const R = '서울특별시 광진구 자양로 117';
const F = '가온시 한빛로 123';

/** 네 길의 가린 글 (한글 사본은 엔진이 가린 글에 손질을 더한 글과 미리 찾아보기 둘 다) */
function paths(md: string): Record<string, string> {
  let han = engine(md, { rules: [...rules] }).text;
  for (const h of missedAddressHits(han)) han = han.slice(0, h.index) + h.masked + han.slice(h.index + h.length);
  let pre = engine(md, { rules: [...rules] }).text;
  for (const h of missedAddressHits(md)) pre = pre.slice(0, h.index) + h.masked + pre.slice(h.index + h.length);
  return {
    보낼글: redactForCloud(md, { rules }).text,
    글사본: redactMarkdownCells(md, { rules, breaks: true }).text,
    한글사본: han,
    한글미리: pre,
    쪽글: redactText(md.replace(/<br>/g, '\n'), { rules }).text.replace(/\n/g, '<br>'),
  };
}
const all = (md: string, want: string) => { for (const [name, text] of Object.entries(paths(md))) expect(text, `${name}: ${md}`).toBe(want); };

describe('번지 뒤 낱말의 첫 글자가 세는 말과 같아도 주소다', () => {
  const next = ['대표자 홍길동', '세대주 김가온', '주민센터', '회의실', '부근', '일대', '일원', '원장실', '장소 안내', '건물', '위원회 사무실', '차량 진입로'];
  it.each(next)('같은 줄: %s', (word) => all(`${F} ${word}`, `가온시 ●●● ●●● ${word}`));
  it.each(['일시: 2026. 12. 1.', '대표: 홍길동', '주민등록번호', '세대원 3명'])('다음 줄·칸 안 다음 줄: %s', (word) => {
    all(`| 구분 | ${F}<br>${word} |`, `| 구분 | 가온시 ●●● ●●●<br>${word} |`);
    expect(redactForCloud(`${F}\n\n${word}`, { rules }).text).toBe(`가온시 ●●● ●●●\n\n${word}`);
  });
  it('세는 말은 그대로 주소가 아니다 (붙은 것, 띄운 온전한 세는 말, 조사가 붙은 세는 말, 줄이 바뀐 뒤의 세는 말)', () => {
    for (const s of ['가온시 한빛로 123명', '가온시 한빛로 123 명', '가온시 평가로 2회', '가온시 탐방로 3 개소', '가온시 둘레길 5 곳', '가온시 둘레길 12개월', '가온시 보조로 5 만원 지급', '가온시 둘레길 3일간',
      '가온시 대표로 5 명이 참석했다', '가온시 자료로 3 건을 제출함', '가온시 국비로 10 억을 편성', '가온시 보조로 5 만원을 지급', '가온시 탐방로 3 개소를 정비', '가온시 둘레길 3 일간의 행사', '가온시 계획대로 3 월에 시행', '가온시 둘레길 2 회씩 운영',
      '가온시 대표로 5 명이었다', '가온시 둘레길 12 개월간 운영', '가온시 계획대로 3 년째 시행', '가온시 예비비로 5 천만원을 편성', '가온시 국비로 2 억여 원을 편성', '가온시 대표로 3 명뿐이다', '가온시 대표로 3 명임', '가온시 보조로 3 개월분 지급', '가온시 계획대로 2 주째 진행']) {
      for (const [name, text] of Object.entries(paths(s))) expect(text, `${name}: ${s}`).toBe(s);
    }
    // 쪽 글은 문장 가운데에서 줄이 바뀐다
    const wrapped = '가온시 대표로 3\n명 참석';
    expect(redactText(wrapped, { rules }).text).toBe(wrapped);
    expect(redactForCloud(wrapped, { rules }).text).toBe(wrapped);
  });
});

describe('두세 낱말 건물 이름 뒤의 동·호', () => {
  const tails: Array<[string, string]> = [
    ['자양현대 6차 101동 1004호', '●●●● ●● ●●●● ●●●●●'], ['래미안 광진 101동 1004호', '●●● ●● ●●●● ●●●●●'], ['광진 한빛마을 2단지 203동 1501호', '●● ●●●● ●●● ●●●● ●●●●●'], ['한빛 타워 3층 301호', '●● ●● ●● ●●●●'],
  ];
  it.each(tails)('%s', (tail, masked) => {
    for (const [base, head] of [[R, '서울특별시 광진구 ●●● ●●●'], [F, '가온시 ●●● ●●●']]) {
      all(`| 주소 | ${base} ${tail} |`, `| 주소 | ${head} ${masked} |`);
      all(`| 주소 | ${base},<br>${tail} |`, `| 주소 | ${head},<br>${masked} |`);
      all(`| 주소 | ${base} (자양동) ${tail} |`, `| 주소 | ${head} (●●●) ${masked} |`);
    }
    // 한 주소 = 한 걸림: 되돌리면 원래 글
    const src = `주소: ${R} (자양동) ${tail}`;
    expect(restoreWith(maskTable(src), redactForCloud(src, { rules }).text)).toBe(src);
  });
  it('문서 번호·집 수 낱말이나 수가 낀 글은 건물 이름이 아니다', () => {
    for (const tail of ['의안 제2호 3동 120호', '전체 임대 2동 300호', '2025년 준공 3동 120호', '신축 공동주택 3동 120호 건설', '재건축 임대주택 2동 300호 공급', '관련 의안 제2호 3동 120호', '김가온 4명 101동 1004호', '건축 연면적 5000 3층 2호']) {
      all(`${F} ${tail}`, `가온시 ●●● ●●● ${tail}`);
    }
  });

  it('괄호 참고항목은 안의 글을 가르지 않고 가린다 (수를 적은 괄호를 빼면 건물 이름·뒤의 동·호가 나간다)', () => {
    all(`| 주소 | ${F} (한빛아파트 300세대) |`, '| 주소 | 가온시 ●●● ●●● (●●●●● ●●●●●) |');
    all(`| 주소 | ${F} (정원 200명) 101동 1004호 |`, '| 주소 | 가온시 ●●● ●●● (●● ●●●●) ●●●● ●●●●● |');
  });
});

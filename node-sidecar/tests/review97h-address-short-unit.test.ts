/** 공동주택 이름 뒤에 줄여 적은 동·호 — 지번 주소 뒤에 아파트 이름과 "동-호" 를 적는 옛 표기("재송동 1182-1 장산동국아파트 103-1512")는
 *  줄여 적은 동·호가 주소 바로 뒤에 있을 때만 받아, 아파트 이름이 끼면 이름과 동·호가 다섯 길 모두에 그대로 남았다
 *  (r97 8회차: 보낼 글을 가림 규칙과 무관한 정규식으로 훑어 찾았다. 실문서의 토지 소유자 주소 칸 11곳).
 *  이름은 공동주택 꼴일 때만 받는다: 아무 낱말이나 받은 첫 고침은 독립 검증에서 주소 뒤의 부서·사람·전화·문서번호·수의 범위 69꼴을 가렸다 */

import { describe, it, expect } from 'vitest';
import { redactMarkdown as engine } from 'kordoc';
import { missedAddressHits, redactForCloud, redactMarkdownCells, redactText } from '../src/core/redact/rules.js';

const rules = ['address'] as const;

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

describe('공동주택 이름 뒤에 줄여 적은 동·호까지 가린다', () => {
  // [기본 주소, 뒤 글, 남으면 안 되는 토막들]
  const forms: Array<[string, string, string[]]> = [
    ['부산광역시 해운대구 재송동 1182-1', ' 장산동국아파트 103-1512', ['장산동국', '1512']],
    ['대구시 동구 동부로 1', ' 신천주공 APT 106-306', ['신천주공', 'APT', '306']],
    ['대구시 수성구 범물동 1281', ', 청구타운 101-905', ['청구타운', '905']],
    ['서울 서초구 반포동 1176', ' 반포아파트 63-305', ['반포아파트', '305']],
    ['평택시 칠원동 499', ' 동광APT 105-401', ['동광', '401']],
    ['가온시 한빛로 123', ' 한빛마을 103-1512', ['한빛마을', '1512']],
    ['가온시 한빛로 123', ', 한빛마을 2단지 203-1501', ['2단지', '1501']],
    ['가온시 한빛로 123', ' 가온현대 2차 101-1004', ['가온현대', '1004']],
    ['가온시 중앙동 123-4', ' 가온아파트 101-1004', ['가온아파트', '1004']],
    ['울산광역시 동구 동부동 146', ' 현대하이야트맨션 201-305', ['하이야트', '305']],
    ['포항시 남구 대잠동 470-6', ' 이동우방파크빌 103-1405', ['우방', '1405']],
  ];
  it.each(forms)('%s%s', (base, tail, left) => {
    for (const cell of [`${base}${tail}`, `| 주소 | ${base}${tail} |`, `| 주소 | ${base}<br>${tail.replace(/^,? /, '')} |`]) {
      const out = paths(cell);
      for (const [name, text] of Object.entries(out)) for (const l of left) expect(text, `${name}: ${cell}`).not.toContain(l);
      expect(new Set(Object.values(out)).size, JSON.stringify(out)).toBe(1);
    }
  });

  it('주소 뒤의 다른 글은 전과 같다', () => {
    const base = '가온시 한빛로 123';
    for (const tail of ['전화 450-7114', '대표전화 450-7114', 'TEL 450-7114', '팩스 450-7115', '면적 120-150', '사업기간 2025-2026', '공고 2026-0042', '문서번호 2026-1234', '접수 2026-123', '의안 12-345',
      '한빛마을 103-1512에서 열린 행사', '한빛마을 103-15', '한빛마을 2025-2026', '주민자치회 운영 3동 대표', '총무과 담당 김가온', '정원 100-150',
      // 독립 검증이 찾은 과잉 꼴: 부서·사람·전화, 문서·관리 번호, 수의 범위
      '총무과 450-7114', '총무과 김가온 450-7114', '담당 김가온 2133-7240', '김가온 주무관 450-7114', '민원실 450-7114', '관리사무소 450-7114', '총무과 전화 450-7114', '김가온 연락처 450-7114',
      '구청 대표전화 450-7114', '02 450-7114', '사건 2026-1234', '과제 2026-123', '코드 12-345', '예산액 100-2000', '참석 인원 100-150', '모집 정원 100-150', '주차대수 100-150',
      '아파트 300-500', '임대아파트 120-150', '신축 아파트 300-500', '주공 120-150', '가온빌딩 450-7114']) {
      for (const [name, text] of Object.entries(paths(`${base} ${tail}`))) expect(text, `${name}: ${tail}`).toBe(`가온시 ●●● ●●● ${tail}`);
    }
  });
});

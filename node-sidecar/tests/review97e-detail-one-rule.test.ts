/** 주소 뒤 글의 판정 한 벌 — 같은 글을 가려도 길(외부 AI 로 보낼 글·글 파일 사본·한글 사본 손질·PDF 쪽 글)에 따라 범위가 달랐다:
 *  보낼 글·글 파일 사본은 주소 다음 줄의 "101동 대표"·"3동 주민센터"·"1호 안건" 의 동·호를 가리고 한글 사본은 남겼으며,
 *  "회의실 301호"·"가동 3층" 은 한글 사본만 가렸다. 쪽 글에서는 엔진이 다음 줄의 "1호 안건"·"300호 규모" 까지 가렸다.
 *  판정을 rules.ts detailAfter 하나로 모았다 (r97 5회차) */

import { describe, it, expect } from 'vitest';
import { redactMarkdown as engine } from 'kordoc';
import { detailAfter, missedAddressHits, redactForCloud, redactMarkdownCells, redactText } from '../src/core/redact/rules.js';

const rules = ['address'] as const;
const A = '서울특별시 광진구 자양로 117';

/** 네 길의 가린 글 (줄바꿈 표지는 길에 맞게: 칸 안 <br>, 쪽 글은 실제 줄바꿈) */
function paths(cell: string): Record<string, string> {
  const md = `| 주소 | ${cell} |`;
  // 한글 사본: 엔진이 가린 글에 손질(missedAddressHits)을 더한 글
  let han = engine(md, { rules: [...rules] }).text;
  for (const h of missedAddressHits(han)) han = han.slice(0, h.index) + h.masked + han.slice(h.index + h.length);
  // 미리 찾아보기는 원문에서 찾는다
  let pre = engine(md, { rules: [...rules] }).text;
  for (const h of missedAddressHits(md)) pre = pre.slice(0, h.index) + h.masked + pre.slice(h.index + h.length);
  const br = (s: string) => s.replace(/\n/g, '<br>');
  return {
    보낼글: redactForCloud(md, { rules }).text,
    글사본: redactMarkdownCells(md, { rules, breaks: true }).text,
    한글사본: han,
    한글미리: pre,
    쪽글: br(redactText(md.replace(/<br>/g, '\n'), { rules }).text),
  };
}

describe('주소 뒤 글: 네 길이 같은 범위를 가린다', () => {
  const others = ['101동 대표 홍길동', '3동 주민센터', '1호 안건', '2호 서식', '의안 123호', '300호 규모', '3층 대회의실', '연락처'];
  it.each(others)('주소 다음 줄의 다른 글은 어느 길에서도 그대로: %s', (next) => {
    for (const [name, text] of Object.entries(paths(`${A}<br>${next}`))) expect(text, name).toBe(`| 주소 | 서울특별시 광진구 ●●● ●●●<br>${next} |`);
  });

  const details: Array<[string, string]> = [
    ['101동 1004호', '●●●● ●●●●●'], ['회의실 301호', '●●● ●●●●'], ['가동 3층', '●● ●●'], ['제101동 제1004호', '●●●●● ●●●●●●'], ['12호에 거주', '●●●에 거주'],
    ['정부세종청사 2동 공정거래위원회', '●●●●●● ●● 공정거래위원회'], ['(자양동, 광진아파트)', '(●●●, ●●●●●)'], ['101동 201호<br>(자양동, 광진아파트)', '●●●● ●●●●<br>(●●●, ●●●●●)'],
  ];
  it.each(details)('주소 다음 줄의 상세주소는 어느 길에서도 가린다: %s', (next, masked) => {
    for (const [name, text] of Object.entries(paths(`${A}<br>${next}`))) expect(text, name).toBe(`| 주소 | 서울특별시 광진구 ●●● ●●●<br>${masked} |`);
    for (const [name, text] of Object.entries(paths(`${A},<br>${next}`))) expect(text, name).toBe(`| 주소 | 서울특별시 광진구 ●●● ●●●,<br>${masked} |`);
  });

  it('같은 줄도 같은 판정이다', () => {
    for (const [next, masked] of [['3동 주민센터', '3동 주민센터'], ['101동 대표', '101동 대표'], ['(자양동) 101동 1004호', '(●●●) ●●●● ●●●●●'], [', (자양동, 광진아파트)', ', (●●●, ●●●●●)'], ['(우)05026', '(우)05026']]) {
      const sep = next.startsWith(',') ? '' : ' ';
      for (const [name, text] of Object.entries(paths(`${A}${sep}${next}`))) expect(text, `${name}: ${next}`).toBe(`| 주소 | 서울특별시 광진구 ●●● ●●●${sep}${masked} |`);
    }
  });

  it('엔진이 못 잡는 주소(가상의 시)도 같은 판정이다', () => {
    const md = (next: string) => `| 주소 | 가온시 한빛로 123<br>${next} |`;
    for (const next of ['101동 대표', '2호선 환승', '1호 안건']) {
      expect(redactForCloud(md(next), { rules }).text, next).toBe(`| 주소 | 가온시 ●●● ●●●<br>${next} |`);
      expect(missedAddressHits(md(next)).map((h) => md(next).slice(h.index, h.index + h.length)), next).toEqual(['한빛로 123']);
    }
    expect(redactForCloud('가온시 중앙동 5 2호선 환승', { rules }).hits).toEqual([]);
    expect(redactForCloud('가온시 중앙동 123 101동 1004호', { rules }).text).toBe('가온시 ●●● ●●● ●●●● ●●●●●');
  });

  it('판정 함수: 상세주소 → 괄호 → 상세주소 차례, 닫는 괄호 뒤의 괄호는 다른 글', () => {
    const at = (s: string, breaks = false) => { const d = detailAfter(s, A.length, breaks); return d ? s.slice(d.from, d.to) : ''; };
    expect(at(`${A}, 101동 1004호 (자양동)`)).toBe('101동 1004호 (자양동)');
    expect(at(`${A} (자양동) 101동 1004호 (본관)`)).toBe('(자양동) 101동 1004호');
    expect(at(`${A}<br>101동 1004호`)).toBe('');
    expect(at(`${A}<br>101동 1004호`, true)).toBe('101동 1004호');
    expect(at(`${A}\n101동 1004호`)).toBe('101동 1004호');
  });
});

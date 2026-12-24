/** 97차 k43: kordoc 이 지역번호 없는 전화를 스스로 가리게 된 뒤에도(엔진 쪽에 같은 규칙이 들어가는 중) 앱의 결과가 같은가.
 *  칸을 이어 본 줄(splitCellHits)은 "엔진은 그런 번호를 가리지 않는다"에 기대고 있어, 그 엔진에서는 통계 표의 빈 값 "-" 을 사이에 둔 두 수
 *  ("| 전화 | 3210 | - | 2984 |")가 전화로 가려졌다 (만들고 있는 엔진 판으로 재현). 같은 번호를 엔진과 앱이 함께 잡아도 한 곳으로 센다.
 *  여기서는 엔진에 그 규칙을 흉내 내 더한다 */
import { describe, it, expect, vi } from 'vitest';
import type { RedactHit } from 'kordoc';

vi.mock('kordoc', async (orig) => {
  const k = await orig<typeof import('kordoc')>();
  // 이름표·직위 바로 뒤의 "국번-4자리"
  const LOCAL = /(?<=(?:전화|팩스|연락처|☎|주무관|과장)[\s(|]{0,4})([2-9]\d{2,3})( ?- ?)(\d{4})(?!\d)/g;
  const more = <T extends { text: string; hits: RedactHit[] }>(src: string, r: T, rules?: readonly string[]): T => {
    if (rules && !rules.includes('phone')) return r;
    const add = [...src.matchAll(LOCAL)].map((m): RedactHit => ({ rule: 'phone', index: m.index, length: m[0].length, masked: '●'.repeat(m[1].length) + m[2] + m[3] }))
      .filter((h) => !r.hits.some((o) => o.index < h.index + h.length && h.index < o.index + o.length));
    let text = r.text;
    for (const h of add) text = text.slice(0, h.index) + h.masked + text.slice(h.index + h.length);
    return { ...r, text, hits: [...r.hits, ...add].sort((a, b) => a.index - b.index) };
  };
  return {
    ...k,
    redactText: ((t: string, o?: { rules?: readonly string[] }) => more(t, k.redactText(t, o as never), o?.rules)) as typeof k.redactText,
    redactMarkdown: ((t: string, o?: { rules?: readonly string[] }) => more(t, k.redactMarkdown(t, o as never), o?.rules)) as typeof k.redactMarkdown,
  };
});

const { DEFAULT_REDACT_RULES, redactMarkdown: engine } = await import('kordoc');
const { missedHits, redactForCloud, redactMarkdownCells, redactText } = await import('../src/core/redact/rules.js');
const rules = [...DEFAULT_REDACT_RULES, 'address' as const];

describe('지역번호 없는 전화를 엔진도 가릴 때', () => {
  it('시험 전제: 흉내 낸 엔진이 국번부터 적은 전화를 가린다', () => {
    expect(engine('시설과장 ☎2133-7240', { rules }).text).toBe('시설과장 ☎●●●●-7240');
  });

  it.each([
    '| 접수 경로 | 2024 | 2025 | 2026 |\n| --- | --- | --- | --- |\n| 전화 | 3210 | - | 2984 |\n| 팩스 | 312 | - | 2024 |',
    '| 구분 | 가 | 나 | 다 |\n| --- | --- | --- | --- |\n| 김가온 주무관 | 2234 | - | 5678 |',
    '<table>\n<tr><td>전화 민원</td><td>3234</td><td>-</td><td>5678</td></tr>\n</table>',
    '[["전화","3210","-","2984"],["팩스","312","-","2024"]]',
  ])('통계 표의 빈 값 칸을 사이에 둔 두 수는 가리지 않는다: %s', (md) => {
    expect(redactMarkdownCells(md, { rules, breaks: true }).text).toBe(md);
    expect(redactForCloud(md, { rules }).text).toBe(md);
  });

  it('칸에 나눠 적은 휴대전화·주민등록번호는 전처럼 가린다', () => {
    expect(redactMarkdownCells('| 김가온 | 010 | 1234 | 5678 |', { rules, breaks: true }).text).toBe('| 김가온 | 010 | ●●●● | 5678 |');
    expect(redactMarkdownCells('| 주민등록번호 | 900101 | - | 1234567 |', { rules, breaks: true }).hits.map((h) => h.rule)).toEqual(['rrn']);
  });

  it('엔진과 앱이 함께 잡는 번호를 두 번 세지 않는다', () => {
    const md = '시설과장 ☎2133-7240, 전화 450-7114 /전송 450-7115\n\n이가온 과장(2110-1450), TEL (02)2253-7521-3\n\n| 성명 | 연락처 |\n| --- | --- |\n| 김가온 | 2133-7244 |';
    const n = 6;
    for (const [name, hits] of Object.entries({ 보낼글: redactForCloud(md, { rules }).hits, 글사본: redactMarkdownCells(md, { rules, breaks: true }).hits, 쪽글: redactText(md, { rules }).hits, 미리: [...engine(md, { rules }).hits, ...missedHits(md, rules)] })) {
      const phones = hits.filter((h) => h.rule === 'phone').sort((a, b) => a.index - b.index);
      expect(phones, name).toHaveLength(n);
      for (let i = 1; i < phones.length; i++) expect(phones[i].index, name).toBeGreaterThanOrEqual(phones[i - 1].index + phones[i - 1].length);
    }
    // 한글 사본: 엔진이 가린 글에서 손질이 더 찾는 것은 엔진이 놓친 것뿐이다
    const copy = engine(md, { rules });
    expect(copy.hits.filter((h) => h.rule === 'phone').length + missedHits(copy.text, rules).length).toBe(n);
  });
});

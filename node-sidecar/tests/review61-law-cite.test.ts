/** 61차 L: 법령 점검의 인용 문장 찾기(citingSentence)가 내용이 모자란 인용(표 칸)마다 글 나머지 전체를 줄로 쪼개 다듬었다.
 *  143만 자·인용 199개에 2.9초 동안 엔진 주 스레드가 멈췄다. 시간은 글을 한 번 줄로 쪼개는 시간에 견준다 */

import { describe, expect, it } from 'vitest';
import { findCitations, normalizeText } from '../src/core/law/cite.js';
import { citingSentence } from '../src/core/law/match.js';

describe('61차: 인용 문장 찾기는 인용 수에 글 길이를 곱하지 않는다', () => {
  it('143만 자·인용 200개: 인용 문장 찾기 전부가 글 한 번 줄로 쪼개는 시간의 3배 안', () => {
    const LAWS = ['지방자치법', '지방공무원법', '지방재정법', '행정절차법'];
    const rows = Array.from({ length: 200 }, (_, i) => `| ${i + 1} | 「${LAWS[i % LAWS.length]}」 제${(i % 150) + 1}조 |`);
    const body = Array.from({ length: 30_000 }, () => '이 규정은 직원의 복무와 근무 조건을 정함을 목적으로 한다.').join('\n');
    const raw = `${rows.join('\n')}\n${body}`;
    const found = findCitations(raw);
    const text = normalizeText(raw);
    const cites = [...new Set(found.flatMap((f) => [...f.texts, ...f.names]))];
    expect(found.length).toBeGreaterThanOrEqual(150);
    let t0 = performance.now();
    for (let k = 0; k < 3; k++) text.split('\n').map((l) => l.trim());
    const oneSplit = (performance.now() - t0) / 3;
    t0 = performance.now();
    const sentences = found.map((f) => citingSentence(text, f.start, f.end, cites));
    const all = performance.now() - t0;
    expect(all, `인용 ${found.length}개 ${all.toFixed(0)}ms, 글 한 번 쪼개기 ${oneSplit.toFixed(1)}ms`).toBeLessThan(Math.max(3 * oneSplit, 30) * (process.env.CI ? 3 : 1));
    // 내용이 모자란 표 칸 인용은 다음 줄까지 붙는다
    expect(sentences[0]).toMatch(/지방자치법/);
    expect(sentences[0]).toMatch(/\| 2 \||제2조/);
  });

  it('다음 줄은 빈 줄을 건너뛴 첫 줄, 글 끝이면 그 인용만', () => {
    const text = '「지방자치법」 제5조\n\n\n이 규정은 직원의 근무 조건을 정함을 목적으로 한다.';
    const f = findCitations(text)[0];
    expect(citingSentence(text, f.start, f.end, f.texts)).toBe('「지방자치법」 제5조 이 규정은 직원의 근무 조건을 정함을 목적으로 한다.');
    const end = '목록: 「지방자치법」 제5조';
    const g = findCitations(end)[0];
    expect(citingSentence(end, g.start, g.end, g.texts)).toBe('목록: 「지방자치법」 제5조');
  });
});

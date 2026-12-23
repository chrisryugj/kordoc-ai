/** 고칠 값의 보일 글 — 파싱한 문서의 물결은 "\~" 로 적힌다. 고칠 값(fix)은 그 글 그대로라야 문서에 바꿔 넣을 수 있는데,
 *  화면도 같은 값을 보여 "2026-06-11\~06-15 → 바르게: 2026. 6. 11.\~6. 15." 처럼 역슬래시가 보였고, 편집기 AI 에 넘긴 "바르게" 글은
 *  문서에서 찾을 수 없었다. 문서에 넣는 값은 그대로 두고 보일 글(shown)을 따로 준다 (r97 5회차) */
import { describe, expect, it } from 'vitest';
import { lintText, replaceWords } from '../src/core/gongmun/lint.js';

describe('고칠 값: 문서에 넣는 글과 화면에 보일 글', () => {
  it('파싱한 글의 물결 표기는 보일 글에서만 푼다', () => {
    const text = '제목 근무변경(현장대응단, 2026-06-11\\~06-15)';
    const [f] = lintText(text, { parsed: true }).filter((x) => x.rule === 'DATE_HYPHEN');
    expect(f.fix).toEqual({ from: '2026-06-11\\~06-15', to: '2026. 6. 11.\\~6. 15.', shown: { from: '2026-06-11~06-15', to: '2026. 6. 11.~6. 15.' } });
    // 문서에 넣는 값은 표기가 있어야 파싱한 글에서 찾는다
    expect(replaceWords(text, f.fix!.from, f.fix!.to).text).toBe('제목 근무변경(현장대응단, 2026. 6. 11.\\~6. 15.)');
    expect(replaceWords(text, f.fix!.shown!.from, f.fix!.shown!.to).count).toBe(0);
  });

  it('병합 칸 표(HTML)의 줄은 그 표의 규칙으로 푼다 (역슬래시는 원문 글자)', () => {
    const [f] = lintText('<table><tr><td>기간</td><td>R&amp;D 2026.11.05 접수</td></tr></table>', { parsed: true }).filter((x) => x.fix);
    expect(f.fix?.shown).toBeUndefined();
    expect(f.fix).toEqual({ from: '2026.11.05', to: '2026. 11. 5' });
  });

  it('표기가 없으면 보일 글을 따로 주지 않는다', () => {
    const [f] = lintText('가. 기간: 2026-06-11~06-15', { parsed: true }).filter((x) => x.rule === 'DATE_HYPHEN');
    expect(f.fix).toEqual({ from: '2026-06-11~06-15', to: '2026. 6. 11.~6. 15.' });
  });

  it('직접 넣은 글(파싱하지 않은 글)의 역슬래시는 사용자가 쓴 글자다', () => {
    const [f] = lintText('가. 기간: 2026-06-11\\~06-15').filter((x) => x.rule === 'DATE_HYPHEN');
    expect(f.fix?.shown).toBeUndefined();
  });

  it('인용한 글·사실 판단 지적의 예시도 표기를 푼다', () => {
    const [f] = lintText('가. 「2026-06-11\\~06-15 근무 계획」 참조', { parsed: true }).filter((x) => x.rule === 'DATE_HYPHEN');
    expect(f.fix).toBeUndefined();
    expect(f.suggestion).toBe('인용한 글이면 그대로 두세요. 고친다면: 2026. 6. 11.~6. 15.');
  });
});

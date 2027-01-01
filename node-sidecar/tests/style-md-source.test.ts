/** 마크다운 원고(각주·링크 정의·코드 블록·강제 줄바꿈·알림 상자)를 우리 서식으로 맞출 때 뜻이 그대로인가 */

import { describe, expect, it } from 'vitest';
import { headingText, mdChunks, normalizeContent } from '../src/core/style/normalize.js';
import { DEFAULT_SETTINGS } from '../src/infra/config.js';
import { officialFrame } from '../src/core/gongmun/index.js';

const body = (md: string) => normalizeContent(md, { textSource: true }).markdown;

describe('마크다운 원고 다듬기', () => {
  it('각주 정의는 하나씩 남겨 맨 끝에 모은다 (여러 줄이 한 각주로 합쳐졌다)', () => {
    const md = body('# 계획\n\n- 대상 확대[^1]\n\n[^1]: 2026년 말 기준\n[^2]: 조례 제5조\n\n- 근거 정비[^2]');
    expect(md.trimEnd().endsWith('[^1]: 2026년 말 기준\n[^2]: 조례 제5조')).toBe(true);
    expect(md).toContain('- 대상 확대[^1]\n- 근거 정비[^2]');
  });

  it('부른 링크 정의는 링크로 남고, 부르지 않은 정의는 본문(출처 목록)이다', () => {
    const md = body('# 계획\n\n[안내][1]를 본다.\n\n[1]: https://a.kr/x\n[2]: https://b.kr/y');
    expect(md).toContain('[안내][1]를 본다.');
    expect(md.trimEnd().endsWith('\n[1]: https://a.kr/x')).toBe(true);
    expect(md.indexOf('https://b.kr/y')).toBeLessThan(md.indexOf('https://a.kr/x'));
  });

  it('빈 줄이 든 코드 블록은 한 덩이로 두고 뒤의 글은 코드가 되지 않는다', () => {
    for (const fence of ['```', '~~~']) {
      const code = `${fence}\n첫 줄\n\n둘째 줄\n${fence}`;
      expect(mdChunks(`앞 글\n\n${code}\n\n## 다음`)).toContain(code);
      const md = body(`# 계획\n\n${code}\n\n## 다음 장\n\n- 항목`);
      expect(md).toContain(code);
      expect(md).toContain('\n## 다음 장');
    }
    // 닫지 않은 코드 블록은 글을 삼키지 않는다
    expect(body('# 계획\n\n```\n첫 줄\n\n둘째 줄')).toContain('둘째 줄');
  });

  it('줄 끝의 \\ 와 빈칸 둘은 줄을 나누고 글자로 남지 않는다', () => {
    const md = body('# 계획\n\n첫 줄이다\\\n둘째 줄이다  \n셋째 줄이다');
    expect(md).not.toContain('\\');
    expect(md).toMatch(/첫 줄이다\n+둘째 줄이다\n+셋째 줄이다/);
  });

  it('알림 상자의 이름은 우리말로 바꾼다', () => {
    expect(body('# 계획\n\n> [!WARNING]\n> 마감을 지킨다')).toMatch(/주의\n+마감을 지킨다/);
  });

  it('제목의 끝 # 묶음과 서식·정렬 태그는 글자로 남지 않는다', () => {
    expect(headingText('<center><b>행사 협조</b></center> ##')).toBe('행사 협조');
    expect(headingText('C# 교육 계획')).toBe('C# 교육 계획');
    expect(officialFrame('# <center>행사 협조</center> ##\n\n본문', { ...DEFAULT_SETTINGS.org, name: '가온시' }).docHead?.title).toBe('행사 협조');
  });
});

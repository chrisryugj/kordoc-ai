/** 66차: 내용 문서(.md)에서 표가 바로 윗줄에 빈 줄 없이 붙으면 정리 뒤 "표 1. … | 구분 | … | --- |" 한 문단이 되어
 *  서식 맞추기 결과에 표가 없었다(같은 원문을 kordoc 생성기에 바로 넣으면 표가 된다) */
import { describe, expect, it } from 'vitest';
import { mdChunks, normalizeContent } from '../src/core/style/normalize.js';
import { markdownTables } from '../src/core/style/apply.js';

const md = `# 2026년 점검 결과

표 1. 시설별 점검 결과
| 구분 | 시설 수 | 담당 |
| --- | --- | --- |
| 하천변 산책로 | 8곳 | 안전총괄과 |
| 지하차도 | 4곳 | 도로과 |

- 점검 기간: 6. 1. ~ 6. 19.
`;

describe('윗줄에 붙은 마크다운 표', () => {
  it('표를 앞 글 줄과 다른 덩이로 떼어 표로 남긴다', () => {
    expect(mdChunks(md)).toContain('| 구분 | 시설 수 | 담당 |\n| --- | --- | --- |\n| 하천변 산책로 | 8곳 | 안전총괄과 |\n| 지하차도 | 4곳 | 도로과 |');
    const r = normalizeContent(md, { textSource: true, headingsAsItems: true, depthOffset: 0 });
    expect(r.markdown).not.toMatch(/결과 \| 구분/);
    expect(markdownTables(r.markdown)).toHaveLength(1);
  });

  it('표 안의 줄과 구분 줄이 아닌 줄은 나누지 않는다', () => {
    expect(mdChunks('| 가 | 나 |\n| --- | --- |\n| 1 | 2 |')).toHaveLength(1);
    expect(mdChunks('글 줄\n| 막대 | 하나 |\n다음 줄')).toHaveLength(1);
  });
});

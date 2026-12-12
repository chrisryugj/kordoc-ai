/** 64차(CSV 글 보기와 같은 꼴): 외부 AI 가림이 다른 모양 숫자로 걸린 곳을 push(...) 로 펼쳐 넘겨,
 *  걸린 곳이 12만 곳쯤을 넘는 글(동그라미 숫자로 적은 연락처 20만 줄)에 영어 "Maximum call stack size exceeded" 로 실패했다 */

import { describe, it, expect } from 'vitest';
import { redactForCloud } from '../src/core/redact/rules.js';

describe('걸린 곳이 아주 많은 글', () => {
  it('다른 모양 숫자 연락처 20만 줄도 가린다', () => {
    const text = Array.from({ length: 200_000 }, () => '연락처 ⓪①⓪-①②③④-⑤⑥⑦⑧').join('\n');
    const r = redactForCloud(text, {});
    expect(r.hits.length).toBeGreaterThanOrEqual(200_000);
    expect(r.text).not.toContain('①②③④');
  }, 60_000);
});

/** 표 칸 글의 링크 — 엑셀·CSV·수합에는 기호 없이 */
import { describe, it, expect } from 'vitest';
import { plainLinks } from '../src/core/excel/index.js';

describe('plainLinks', () => {
  it('메일·주소 그대로인 링크는 글만, 그 밖은 "글 (주소)", 보통 글은 그대로', () => {
    expect(plainLinks('[a@b.go.kr](mailto:a@b.go.kr)')).toBe('a@b.go.kr');
    expect(plainLinks('[https://x.go.kr](https://x.go.kr)')).toBe('https://x.go.kr');
    expect(plainLinks('문의: [누리집](https://x.go.kr) 참고')).toBe('문의: 누리집 (https://x.go.kr) 참고');
    expect(plainLinks('[붙임 1] 계획서')).toBe('[붙임 1] 계획서');
  });
});

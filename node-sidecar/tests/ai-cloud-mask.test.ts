/** 외부 AI 로 보내는 글 가리기 — 문서 가리기·결재 전 점검과 같은 범위 (칸에 나눈 번호·칸 안 줄바꿈·편집기 표 읽기 JSON) */

import { describe, it, expect } from 'vitest';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';

describe('외부 AI 가리기', () => {
  it('칸에 나눠 적은 주민번호·전화번호', () => {
    expect(maskForCloud('| 주민등록번호 | 800101 | - | 1234560 |')).not.toContain('1234560');
    expect(maskForCloud('| 연락처 | 010 | 1234 | 5678 |')).not.toContain('1234');
  });

  it('칸 안 줄바꿈으로 끊긴 번호 (<br>·JSON \\n)', () => {
    expect(maskForCloud('| 홍길동 | 010-1234-<br>5678 |')).toContain('010-●●●●-5678');
    expect(maskForCloud(JSON.stringify({ cells: [['연락처', '010-1234-\n5678']] }))).not.toContain('1234');
  });

  it('편집기 표 읽기 결과(JSON 칸 배열)의 나눠 적은 번호', () => {
    const t = JSON.stringify({ cells: [['성명', '주민등록번호', null, null], ['홍길동', '800101', '-', '1234560']] });
    const out = maskForCloud(t);
    expect(out).not.toContain('1234560');
    expect(() => JSON.parse(out)).not.toThrow();
  });

  it('되돌리기 대응표도 같은 가리기로 만든다 (답의 가린 번호를 원래 값으로)', () => {
    const src = '| 홍길동 | 010-1234-<br>5678 |';
    expect(restoreWith(maskTable(src), '연락처 010-●●●●-5678 로 전화')).toBe('연락처 010-1234-5678 로 전화');
  });
});

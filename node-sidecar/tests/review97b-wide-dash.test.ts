/** 전각 줄표(－)·전각 빈칸(U+3000)이 든 번호가 줄바꿈으로 갈린 꼴 — 전각 숫자 옆의 줄표만 반각으로 보아(r97 1회차 narrow),
 *  반각 숫자를 전각 줄표로 이은 번호("010－1234－" / "5678")와 전각 빈칸으로 띄운 전각 번호가 갈리면 외부 AI 로 그대로 나갔다 (r97 2회차) */

import { describe, it, expect } from 'vitest';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';
import { redactMarkdownCells } from '../src/core/redact/rules.js';

describe('전각 줄표·전각 빈칸으로 이은 번호가 갈린 꼴 (외부 AI 로 보낼 글)', () => {
  it('반각 숫자 + 전각 줄표', () => {
    expect(maskForCloud('| 홍길동 | 010－1234－<br>5678 |')).not.toContain('1234');
    expect(maskForCloud('연락처 010－1234－\n5678')).not.toContain('1234');
    expect(maskForCloud('주민등록번호 900101－\n1234567')).not.toContain('1234567');
    expect(maskForCloud('주민등록번호 900101\n－1234567')).not.toContain('1234567');
  });

  it('전각 숫자 + 전각 빈칸', () => {
    expect(maskForCloud('| 홍길동 | ０１０　１２３４<br>５６７８ |')).not.toContain('１２３４');
    expect(maskForCloud('연락처 ０１０　１２３４\n５６７８')).not.toContain('１２３４');
  });

  it('가리지 않는 글자는 원래 글자 그대로 두고 되돌린다', () => {
    const src = '| 홍길동 | 010－1234－<br>5678 |';
    const out = maskForCloud(src);
    expect(out).toContain('010－●●●●－5678');
    expect(restoreWith(maskTable(src), '연락처 010－●●●●－5678')).toBe('연락처 010－1234－5678');
  });

  it('번호가 아닌 전각 줄표·전각 빈칸은 그대로 둔다', () => {
    for (const s of [
      '| 구분 | 2024 | 2025 | 2026 |\n| --- | --- | --- | --- |\n| 건수 | 1,204 | － | 1,311 |\n| 증감 | － | －224 | 331 |',
      '(예시) 10－1＝9 ―― 오류검색번호',
      '기준 －55℃ ~ 160℃ / 500회',
      '기간　2026. 10. 1.　~　10. 5.\n장소　3층　회의실',
      '| 12<br>30 | 1,000<br>2,000 |',
      '회의는 2026－10－01\n2026－10－05 이틀 동안',
    ]) {
      expect(maskForCloud(s), s).toBe(s);
      expect(redactMarkdownCells(s, { rules: ['rrn', 'phone'] }).hits, s).toEqual([]);
    }
  });
});

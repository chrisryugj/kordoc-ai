/** 97차 k31: 80자에서 자른 이름이 점으로 끝났다.
 *  safeFileName 은 끝의 점·빈칸을 떼지만(Windows 탐색기는 점·빈칸으로 끝나는 이름을 열지도 지우지도 못한다. Node 는 경로를
 *  `\\?\` 꼴로 넘겨 그런 이름도 그대로 만든다) 뗀 다음에 80자로 잘라서, 81번째 글자 앞이 점이면 다시 점으로 끝났다.
 *  공문 파일 이름에는 "2026. 12. 24." 같은 날짜가 흔하다. 이 이름을 그대로 폴더 이름으로 쓰는 곳이 있다
 *  (쪽마다 그림으로 저장의 "<이름>_그림", 명부 여러 장의 "<서식>_<명부>") */

import { describe, it, expect } from 'vitest';
import { safeFileName } from '../src/core/output/index.js';

describe('97차 k31: 잘린 이름도 점·빈칸으로 끝나지 않는다', () => {
  it('자른 자리가 점 바로 뒤여도 점을 남기지 않는다', () => {
    const date = `${'가'.repeat(70)} 2026. 12. 24. 시행 알림_그림`;
    expect(date.slice(0, 80).endsWith('.')).toBe(true);
    const got = safeFileName(date);
    expect(got).toBe(`${'가'.repeat(70)} 2026. 12`);
    for (const name of [date, `${'가'.repeat(79)}. 나다라`, `${'가'.repeat(78)} . 나다라`, `${'가'.repeat(77)}. . 나다라`, `${'가'.repeat(78)}.. 나다라`]) {
      const s = safeFileName(name);
      expect(s, name).not.toMatch(/[.\s]$/);
      expect(s.length, name).toBeLessThanOrEqual(80);
      expect(s.startsWith('가'.repeat(70)), name).toBe(true);
    }
  });

  it('점뿐인 앞머리를 자르면 기본 이름으로, 짧은 이름·가운데 점은 그대로', () => {
    expect(safeFileName(`${'가'.repeat(80)}.나다`)).toBe('가'.repeat(80));
    expect(safeFileName('2026. 12. 24. 회의록.')).toBe('2026. 12. 24. 회의록');
    expect(safeFileName('보고 v1.2')).toBe('보고 v1.2');
    // 자른 뒤 예약 이름이 되는 일은 없다(80자). 예약 이름 판정은 그대로
    expect(safeFileName('nul')).toBe('_nul');
  });
});

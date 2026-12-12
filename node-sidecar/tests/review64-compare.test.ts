/** 64차: 비교 대조표가 줄을 넣은 표의 그림 칸을 모두 "[그림 바뀜]"으로 냈다(같은 차례 줄끼리 견줌) → 줄을 맞춘 뒤 견준다 */

import { describe, it, expect } from 'vitest';
import type { IRBlock } from 'kordoc';
import { blockText } from '../src/core/comparator/index.js';

const img = (seed: number) => ({ type: 'image', imageData: { data: new Uint8Array([seed, seed + 1, seed + 2]), mimeType: 'image/png' } });
const cell = (text: string, blocks?: unknown[]) => ({ text, rowSpan: 1, colSpan: 1, ...(blocks ? { blocks } : {}) });
const table = (rows: unknown[][]) => ({ type: 'table', table: { rows: rows.length, cols: 2, cells: rows } }) as unknown as IRBlock;
const head = [cell('사진'), cell('설명')];
const a = (seed = 1) => [cell('![a](a.png)', [img(seed)]), cell('현장 1')];
const b = (seed = 9) => [cell('![b](b.png)', [img(seed)]), cell('현장 2')];

describe('대조표 표 칸 그림', () => {
  it('그림 칸 위에 줄을 넣어도 그림은 그대로', () => {
    const before = table([head, a(), b()]);
    const after = table([head, [cell('(새 줄)'), cell('추가')], a(), b()]);
    expect(blockText(after, before)).not.toContain('[그림 바뀜]');
  });

  it('줄을 지운 표도 그대로', () => {
    const before = table([head, [cell('(지울 줄)'), cell('삭제')], a(), b()]);
    const after = table([head, a(), b()]);
    expect(blockText(after, before)).not.toContain('[그림 바뀜]');
  });

  it('사진만 바꾼 줄은 그 칸만 "[그림 바뀜]"', () => {
    const before = table([head, a(), b()]);
    const after = table([head, [cell('(새 줄)'), cell('추가')], a(), b(50)]);
    const lines = blockText(after, before).split('\n');
    expect(lines[2]).not.toContain('[그림 바뀜]');
    expect(lines[3]).toContain('[그림 바뀜]');
  });

  it('글과 사진을 같이 고친 줄도 같은 자리 짝으로 견준다', () => {
    const before = table([head, a(), b()]);
    const after = table([head, a(), [cell('![b](b.png)', [img(50)]), cell('현장 2 고침')]]);
    expect(blockText(after, before).split('\n')[2]).toContain('[그림 바뀜]');
  });
});

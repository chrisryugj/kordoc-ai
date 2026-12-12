/** 64차(CSV 글 보기와 같은 꼴, 작업자 B 가 찾아 넘긴 곳): 입력 크기만큼 인자를 펼쳐 넘겨(Math.max(...)·push(...))
 *  줄이 12만 개쯤을 넘으면 영어 "Maximum call stack size exceeded" 로 실패하던 곳 */

import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeXlsx } from '../src/core/ai/xlsx.js';
import { rosterFromFile } from '../src/core/collect/dept.js';
import { tempDir } from './tmp-dirs.js';

const N = 200_000;

describe('줄이 아주 많은 입력', () => {
  it('AI 표 뽑기 엑셀 쓰기(writeXlsx) 20만 줄', async () => {
    const rows = Array.from({ length: N }, (_, i) => [`가온 ${i}`, String(i)]);
    const buf = await writeXlsx(['이름', '번호'], rows);
    expect(buf.length).toBeGreaterThan(1000);
  }, 60_000);

  it('부서 명부(머리 칸에 부서 이름표 없음) 20만 줄', async () => {
    const dir = tempDir('kordoc-r64-spread-');
    const csv = join(dir, '명부.csv');
    writeFileSync(csv, `가\n${Array.from({ length: N }, (_, i) => `총무과${i}`).join('\n')}\n`);
    const r = await rosterFromFile(csv);
    expect(r.length).toBeGreaterThan(0);
  }, 60_000);
});

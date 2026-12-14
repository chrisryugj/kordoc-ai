/** 65차 리뷰: 편집기 AI 의 표 읽기(read_table) 결과는 JSON 이라 열 머리 규칙이 없어, 앞 0 빠진 휴대전화와 카드번호가 그대로 나갔다 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import * as ops from '../studio-plugin/kordoc-ai-ops.mjs';
import { toMessages } from '../src/core/ai/agent-step.js';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});

const PHONES = ['1023456789', '1098765432', '1055554444'];
const ROWS = [['성명', '휴대폰', '카드번호'], ...PHONES.map((p, i) => [`직원${i}`, p, `94111234123412${30 + i}`])];
const json = (cells: unknown, more = {}) => JSON.stringify({ table: '0.1.0', rows: 4, cols: 3, ...more, cells });
const kept = (t: string) => { const m = maskForCloud(t); return ROWS.slice(1).flatMap((r) => r.slice(1)).filter((v) => m.includes(v)); };

describe('JSON 으로 나가는 표', () => {
  it('첫 줄(제목 줄이 있으면 그다음)을 열 머리로 보고 가리고, JSON 꼴은 그대로다', () => {
    expect(kept(json(ROWS))).toEqual([]);
    expect(kept(json([['직원 명부', null, null], ...ROWS]))).toEqual([]);
    expect(kept(JSON.stringify(ROWS, null, 1))).toEqual([]);
    const m = JSON.parse(maskForCloud(json(ROWS))).cells;
    expect(m[0]).toEqual(ROWS[0]);
    expect(m[1]).toEqual(['직원0', '10●●●●6789', '9411●●●●●●●●1230']);
  });

  it('줄 범위로 읽은 표는 같이 실은 표 맨 위 줄(head)이 열 머리다', () => {
    expect(kept(json(ROWS.slice(2), { from_row: 2, to_row: 3, head: ROWS.slice(0, 1) }))).toEqual([]);
  });

  it('끝이 잘린 결과의 마지막 줄도 가린다', () => {
    const rows = [ROWS[0], ...Array.from({ length: 60 }, (_, i) => [`직원${i}`, `10${23450000 + i}`, '비고'])];
    for (let cap = 1000; cap < 1060; cap++) {
      const body = toMessages([{ role: 'tool', results: [{ id: 'a', name: 'read_table', output: json(rows) }] }], cap)[0].content;
      expect(maskForCloud(body), String(cap)).not.toMatch(/102345\d{4}/);
    }
  });

  it('금액·건수 열, 열 머리 없는 목록, 값에 | 나 따옴표가 든 칸은 흐트러지지 않는다', () => {
    for (const t of [json([['부서', '금액'], ['총무과', '1023456789']]), '["1023456789","가온"],["1098765432","나래"]', json([['성명', '비고'], ['김"가온', 'a|b']])]) expect(maskForCloud(t)).toBe(t);
    const t = json([['비고', '연락처'], ['a|b "c" \\ 줄\n바꿈', '1023456789']]);
    expect(JSON.parse(maskForCloud(t)).cells[1]).toEqual(['a|b "c" \\ 줄\n바꿈', '10●●●●6789']);
  });

  it('가린 값은 답에서 되돌린다', () => {
    const t = json(ROWS);
    expect(restoreWith(maskTable(t), maskForCloud(t))).toBe(t);
  });

  it('read_table: from_row 로 나눠 읽으면 표 맨 위 줄들을 head 로 같이 준다', () => {
    const doc = HwpDocument.createEmpty();
    doc.createBlankDocument();
    const t = (ops.insertTable(doc, { after: '0.0', rows: [['직원 명부', '', ''], ...ROWS] }) as { table: string }).table;
    const read = (a: object) => ops.readTable(doc, { table: t, ...a }) as { cells: string[][]; head?: string[][] };
    expect(read({}).head).toBeUndefined();
    const part = read({ from_row: 3, row_count: 1 });
    expect(part.head).toEqual([['직원 명부', '', ''], ...ROWS.slice(0, 2)]);
    expect(part.cells).toEqual([ROWS[2]]);
    expect(read({ from_row: 1 }).head).toEqual([['직원 명부', '', '']]);
    expect(kept(JSON.stringify(part))).toEqual([]);
  });
});

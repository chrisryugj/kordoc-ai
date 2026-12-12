/** 64차: 서식 채우기
 *  1 선택지 칸이 같은 이름의 다른 사람 칸까지 체크했다(군인 재해보상법 청구서: 청구인 1 "문자 수신 여부"만 골랐는데 청구인 1·2·3 세 칸).
 *    → 칸 자리(places)를 받으면 그 자리 칸만 바꾸고, 같은 이름 다른 칸은 same_elsewhere 로 알린다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'kordoc';
import { corpus, hasCorpus, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const { formFill, formSchema } = await import('../src/core/fill/index.js');

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const licbyl = (key: string) => {
  const f = readdirSync(corpus('licbyl')).find((x) => x.startsWith(key) && x.endsWith('.hwpx'))!;
  const p = join(env.work, `${key}.hwpx`);
  copyFileSync(corpus(`licbyl/${f}`), p);
  return p;
};
const cellsOf = async (b64: string) => {
  const b = Buffer.from(b64, 'base64');
  const r = await parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, { layoutTables: 'keep', keepTrailingEmptyCols: true });
  const out: string[][][] = [];
  const walk = (bl: any[]) => { for (const x of bl) { if (x.type !== 'table' || !x.table) continue; out.push(x.table.cells.map((rw: any[]) => rw.map((c) => c?.text ?? ''))); for (const rw of x.table.cells) for (const c of rw) if (c?.blocks?.length) walk(c.blocks); } };
  if (r.success) walk(r.blocks);
  return out;
};
const sq = (t: string) => t.replace(/\s+/g, '');

describe.skipIf(!hasCorpus('licbyl'))('64차 서식 채우기', () => {
  it('같은 이름 선택지 칸 셋(청구인 1·2·3): 칸 자리를 주면 그 칸만 고르고 나머지는 알린다', async () => {
    const path = licbyl('16923667');
    const s = await formSchema({ input_path: path });
    const name = '휴대전화번호';
    const same = s.fields.filter((f) => f.label === name && f.value.includes('['));
    expect(same.length).toBe(3);
    const value = same[0].value.replace('[ ] 예', '[√] 예');
    const r = await formFill({
      input_path: path, dry_run: true, values: { [name]: value },
      places: { [name]: [{ row: same[0].row, col: same[0].col, table: same[0].table }] },
    });
    expect(r.filled.map((f) => f.target)).toEqual([{ table: 0, row: same[0].row, col: 7 }]);
    expect(r.same_elsewhere).toEqual([name]);
    const cells = await cellsOf(r.doc_b64!);
    expect(sq(cells[0][same[0].row][7])).toContain('[√]예');
    expect(sq(cells[0][same[1].row][7])).not.toContain('√');
    expect(sq(cells[0][same[2].row][7])).not.toContain('√');
  });
});

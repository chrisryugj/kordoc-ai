/** 64차: 서식 채우기
 *  1 선택지 칸이 같은 이름의 다른 사람 칸까지 체크했다(군인 재해보상법 청구서: 청구인 1 "문자 수신 여부"만 골랐는데 청구인 1·2·3 세 칸).
 *    → 칸 자리(places)를 받으면 그 자리 칸만 바꾸고, 같은 이름 다른 칸은 same_elsewhere 로 알린다
 *  2 미리보기 한 번이 같은 원본을 여러 번 다시 읽었고(파싱 5~10번 몫), 멈추기를 채우기 사이에 보지 않았다
 *    → 같은 바이트는 한 번만 읽고, 채우기 단계마다 signal 을 본다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'kordoc';
import { corpus, hasCorpus, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
const parses = { n: 0, onCall: null as null | (() => void) };
vi.mock('kordoc', async (orig) => {
  const m = await orig<typeof import('kordoc')>();
  return { ...m, parse: (...a: Parameters<typeof m.parse>) => { parses.n++; parses.onCall?.(); return m.parse(...a); } };
});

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

  it('미리보기 한 번에 같은 원본을 한 번만 읽는다', async () => {
    const path = licbyl('16923667');
    const s = await formSchema({ input_path: path });
    const text = s.fields.filter((f) => !f.value.includes('[') && !f.value.includes('□')).slice(0, 8);
    const box = s.fields.filter((f) => f.value.includes('[ ]')).slice(0, 1);
    const values: Record<string, string> = {};
    for (const f of text) values[f.label] = `가온 ${f.label.slice(0, 4)}`;
    for (const f of box) values[f.label] = f.value.replace('[ ]', '[√]');
    const places = Object.fromEntries(Object.keys(values).map((k) => { const f = s.fields.find((x) => x.label === k)!; return [k, [{ row: f.row, col: f.col, table: f.table }]]; }));
    parses.n = 0;
    await formFill({ input_path: path, values, places, dry_run: true, include_doc: false });
    // 원본·선택지 바꾼 뒤·채운 뒤 한 번씩 (예전 5번)
    expect(parses.n).toBeLessThanOrEqual(4);
    // 값만 고쳐 다시 부른 미리보기는 같은 원본을 다시 읽지 않는다
    parses.n = 0;
    await formFill({ input_path: path, values: { ...values, [text[0].label]: '가온 고침' }, places, dry_run: true, include_doc: false });
    expect(parses.n).toBeLessThanOrEqual(3);
  });

  it('멈추면 채우기 사이에서 그만둔다', async () => {
    const path = licbyl('16923667');
    const s = await formSchema({ input_path: path });
    const f = s.fields.find((x) => x.label === '휴대전화번호' && x.value.includes('['))!;
    const ac = new AbortController();
    parses.n = 0;
    parses.onCall = () => ac.abort();
    try {
      await expect(formFill({ input_path: path, dry_run: true, values: { [f.label]: f.value.replace('[ ]', '[√]'), 성명: '김가온' } }, ac.signal)).rejects.toThrow();
    } finally { parses.onCall = null; }
    expect(parses.n).toBe(1);
  });
});

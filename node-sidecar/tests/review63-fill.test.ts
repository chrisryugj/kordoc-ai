/** 63차: 서식 채우기의 선택지 칸
 *  1 같은 이름의 [ ] 선택지 칸이 두 곳(항공사업법 휴업·폐업 신고서: 서식 제목 칸 안 표와 끝 문장)이면 넣지 않고 "같은 이름 칸이 여러 곳"으로만 알렸다.
 *    앞 칸이 칸 안 표에 들어 있어 칸 글 통째 고치기(patchHwpxBlocks)가 바깥 칸에 글을 덧붙였고, kordoc 채우기는 같은 이름이라 막았다
 *    → 같은 이름·같은 선택지 글의 칸마다 구역 XML 의 상자 글자만 바꾼다(칸 안 표도)
 *  2 □ 옆 위첨자 선택지(약물운전자 정황진술보고서 □<sup>예</sup>)에 "<sup>" 표시가 글자로 들어갔다(kordoc 4.25.81 칸 고치기가 첨자 표시를 글로 씀)
 *    → 상자 글자만 바꾸므로 첨자 run 이 그대로 남는다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'kordoc';
import JSZip from 'jszip';
import { call, corpus, hasCorpus, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const licbyl = (key: string) => {
  const f = readdirSync(corpus('licbyl')).find((x) => x.startsWith(key) && x.endsWith('.hwpx'))!;
  const p = join(env.work, `${key}.hwpx`);
  copyFileSync(corpus(`licbyl/${f}`), p);
  return p;
};
/** 채운 문서의 표 칸 글 (표 차례는 채우기 target 과 같다) */
const cellsOf = async (b64: string) => {
  const b = Buffer.from(b64, 'base64');
  const r = await parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, { layoutTables: 'keep', keepTrailingEmptyCols: true });
  const out: string[][][] = [];
  const walk = (bl: any[]) => { for (const x of bl) { if (x.type !== 'table' || !x.table) continue; out.push(x.table.cells.map((rw: any[]) => rw.map((c) => c?.text ?? ''))); for (const rw of x.table.cells) for (const c of rw) if (c?.blocks?.length) walk(c.blocks); } };
  if (r.success) walk(r.blocks);
  return out;
};
const sectionXml = async (b64: string) => (await JSZip.loadAsync(Buffer.from(b64, 'base64'))).file('Contents/section0.xml')!.async('string');
type Field = { label: string; value: string; row: number; col: number; table?: number };

describe.skipIf(!hasCorpus('licbyl'))('63차 선택지 칸', () => {
  it('같은 이름 [ ] 칸 두 곳(하나는 칸 안 표): 둘 다 고른 상자만 [√] 로', async () => {
    const path = licbyl('18388203');
    const s = await call<{ fields: Field[] }>('form_schema', { input_path: path });
    const name = '외국인 국제항공운송사업';
    const same = s.fields.filter((f) => f.label === name);
    expect(same.length).toBe(2);
    // 같은 물음 두 칸: 두 자리를 다 보낸다(64차부터 자리를 받으면 그 자리 칸만 바꾼다)
    const r = await call('form_fill', {
      input_path: path, values: { [name]: '[√] 휴업 [ ] 폐업' }, dry_run: true,
      places: { [name]: same.map((f) => ({ row: f.row, col: f.col, table: f.table })) },
    });
    expect(r.rejected).toEqual([]);
    expect(r.filled.map((f: any) => f.target)).toEqual([{ table: 0, row: 1, col: 11 }, { table: 0, row: 13, col: 6 }]);
    const cells = await cellsOf(r.doc_b64);
    expect(cells[0][1][11]).toBe('[√] 휴업 [ ] 폐업');
    expect(cells[0][13][6]).toBe('[√] 휴업 [ ] 폐업');
    // 칸 안 표의 두 문단(휴업·폐업)은 문단으로 남는다
    expect((await sectionXml(r.doc_b64)).match(/<hp:t>[^<]*\[√\][^<]*<\/hp:t>/g)?.length).toBe(2);
  });

  it('□ 옆 위첨자 선택지: 첨자 표시가 글자로 들어가지 않고 첨자 run 이 그대로', async () => {
    const path = licbyl('18409013');
    const s = await call<{ fields: Field[] }>('form_schema', { input_path: path });
    const f = s.fields.find((x) => x.label === '태도')!;
    expect(f.value).toContain('□<sup>예</sup> □<sup>아니오</sup>');
    const v = f.value.replace('□<sup>아니오</sup>', '☑<sup>아니오</sup>');
    const before = await sectionXml(Buffer.from(await (await import('node:fs/promises')).readFile(path)).toString('base64'));
    const r = await call('form_fill', { input_path: path, values: { 태도: v }, dry_run: true, places: { 태도: [{ row: f.row, col: f.col, table: f.table }] } });
    const cell = (await cellsOf(r.doc_b64))[r.filled[0].target.table][r.filled[0].target.row][r.filled[0].target.col];
    expect(cell).toContain('∘과도한 흥분 □<sup>예</sup> ☑<sup>아니오</sup>');
    expect(cell).not.toContain('\\<');
    // 바뀐 것은 상자 글자 하나뿐
    const after = await sectionXml(r.doc_b64);
    expect(after.length).toBe(before.length);
    expect([...after].filter((c, i) => c !== before[i]).join('')).toBe('☑');
  });
});

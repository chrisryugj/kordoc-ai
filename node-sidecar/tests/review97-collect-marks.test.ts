/** 같은 서식 문서 취합·문서 수합: 한글 서식의 칸 값에 든 kordoc 표지(첨자 <sup>, 원문 $ 앞 역슬래시)가 결과 엑셀에 그대로 찍히던 것
 *  ("US$5" 가 "US\$5", "30m2" 가 "30m<sup>2</sup>") */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

/** 결과 엑셀의 칸 글. 되읽은 글의 "\$" 는 엑셀 칸의 "$" 다(kordoc 표기) */
async function sheet(path: string): Promise<string[][]> {
  const r = await parse(readFileSync(path));
  const table = (r as { blocks: Array<{ table?: { cells: Array<Array<{ text: string }>> } }> }).blocks.find((b) => b.table)!.table!;
  return table.cells.map((row) => row.map((c) => c.text.replace(/\\\$/g, '$')));
}

describe('서식 칸 값의 표지', () => {
  let doc: string;
  beforeAll(async () => {
    const env = setupEnv();
    doc = join(env.work, '신청서_총무과.hwpx');
    // 한글에 보이는 글: 단가 US$5 · 면적 30m2 (2 는 위첨자)
    writeFileSync(doc, Buffer.from(await markdownToHwpx('# 신청서\n\n| 부서 | 총무과 |\n| --- | --- |\n| 단가 | US\\$5 |\n| 면적 | 30m<sup>2</sup> |\n| 담당자 | 김가온 |\n')));
  });

  it('같은 서식 문서 취합(collect_run)', async () => {
    const found = await call('collect_fields', { paths: [doc] });
    expect(found.fields.map((f: { label: string }) => f.label)).toEqual(['부서', '단가', '면적', '담당자']);
    const r = await call('collect_run', { paths: [doc], fields: ['부서', '단가', '면적'] });
    const cells = await sheet(r.output_path);
    expect(cells[0].slice(1)).toEqual(['부서', '단가', '면적']);
    expect(cells[1].slice(1)).toEqual(['총무과', 'US$5', '30m2']);
  });

  it('문서 수합(collect_gather)', async () => {
    const r = await call('collect_gather', { paths: [doc] });
    expect(r.columns.map((c: { label: string }) => c.label)).toEqual(['부서', '단가', '면적', '담당자']);
    const cells = await sheet(r.output_path);
    expect(cells[1]).toEqual(expect.arrayContaining(['총무과', 'US$5', '30m2', '김가온']));
  });
});

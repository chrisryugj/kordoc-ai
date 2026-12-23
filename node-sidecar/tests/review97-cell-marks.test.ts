/** kordoc 이 표 칸 글(IR)에 넣는 표지가 결과 엑셀·CSV·명부에 그대로 찍히던 것
 *  - 위·아래첨자 <sup>·<sub>: kordoc 4.26.1 부터 엑셀 칸에도 온다(통계표의 "고용률1)" 이 "고용률<sup>1)</sup>")
 *  - 밑줄 <u>, 원문 글자 표시 "\$"·"\<u>" (IR 글 규약: 원문의 $ 와 태그 꼴 글자 앞에 역슬래시) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

/** 칸마다 <is> 안에 넣을 XML 을 받는 엑셀 (서식 있는 글 run 을 적으려고 직접 짠다) */
async function richXlsx(rows: string[][]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="현황" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
  const body = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => `<c r="${String.fromCharCode(65 + ci)}${ri + 1}" t="inlineStr"><is>${c}</is></c>`).join('')}</row>`).join('');
  zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}
const t = (s: string) => `<t>${s}</t>`;
const script = (kind: 'superscript' | 'subscript', a: string, b: string, c = '') => `<r><t>${a}</t></r><r><rPr><vertAlign val="${kind}"/></rPr><t>${b}</t></r>${c ? `<r><t xml:space="preserve">${c}</t></r>` : ''}`;

describe('표 칸 글의 첨자·밑줄 표지와 원문 글자 표시', () => {
  let env: ReturnType<typeof setupEnv>;
  let xlsx: string;
  beforeAll(async () => {
    env = setupEnv();
    xlsx = join(env.work, '현황.xlsx');
    // 엑셀에 보이는 글: 고용률1) · 홍길동* · US$5 · CO2 감축 · $10~$20 · <u>밑줄</u> 글자
    writeFileSync(xlsx, await richXlsx([
      [t('부서'), t('성명'), script('superscript', '고용률', '1)'), t('단가'), t('비고')],
      [t('총무과'), script('superscript', '홍길동', '*'), t('85.5'), t('US$5'), script('subscript', 'CO', '2', ' 감축')],
      [t('민원과'), t('김가온'), t('90.1'), t('$10~$20'), t('&lt;u&gt;밑줄&lt;/u&gt; 글자')],
    ]));
  });

  it('엑셀 표 뽑기(CSV): 엑셀에 보이는 글 그대로', async () => {
    const r = await call('tables_extract', { path: xlsx, format: 'csv' });
    const csv = readFileSync(r.output_path, 'utf8');
    expect(csv).toContain('부서,성명,고용률1),단가,비고');
    expect(csv).toContain('총무과,홍길동*,85.5,US$5,CO2 감축');
    expect(csv).toContain('민원과,김가온,90.1,$10~$20,<u>밑줄</u> 글자');
    expect(r.tables[0].preview[0]).toEqual(['부서', '성명', '고용률1)', '단가', '비고']);
  });

  it('명부 여러 장 만들기의 명부 읽기: 열 이름·값에 태그·역슬래시가 없다', async () => {
    const r = await call('roster_read', { path: xlsx });
    expect(r.header).toEqual(['부서', '성명', '고용률1)', '단가', '비고']);
    expect(r.rows[0].cells).toEqual(['총무과', '홍길동*', '85.5', 'US$5', 'CO2 감축']);
  });

  it('문서 수합: 결과 엑셀의 열 이름·값', async () => {
    const r = await call('collect_gather', { paths: [xlsx] });
    expect(r.columns.map((c: { label: string }) => c.label)).toEqual(['부서', '성명', '고용률1)', '단가', '비고']);
    const out = await parse(readFileSync(r.output_path));
    const cells = (out as { blocks: Array<{ table?: { cells: Array<Array<{ text: string }>> } }> }).blocks.find((b) => b.table)!.table!.cells.map((row) => row.map((c) => c.text));
    expect(cells.flat().some((c) => /<\/?su[pb]>|\\\\\$/.test(c))).toBe(false);
    expect(cells.find((row) => row.includes('홍길동*'))).toEqual(expect.arrayContaining(['US\\$5', 'CO2 감축'])); // 되읽은 IR 글의 "\$" 는 엑셀의 "$"
  });

  it('한글 문서 표 뽑기: 밑줄·첨자 칸', async () => {
    const hwpx = join(env.work, '표.hwpx');
    writeFileSync(hwpx, Buffer.from(await markdownToHwpx('| 구분 | 값 |\n| --- | --- |\n| 면적(m<sup>2</sup>) | <u>밑줄 값</u> |\n| 단가 | US\\$5 |\n')));
    const r = await call('tables_extract', { path: hwpx, format: 'csv' });
    const csv = readFileSync(r.output_path, 'utf8');
    expect(csv).toContain('면적(m2),밑줄 값');
    expect(csv).toContain('단가,US$5');
  });

  it('CSV 는 적힌 글자 그대로 (표지로 읽지 않는다)', async () => {
    const csv = join(env.work, '원문.csv');
    writeFileSync(csv, '이름,값\n태그,<u>글자</u> \\$5\n');
    const r = await call('tables_extract', { path: csv, format: 'csv' });
    expect(readFileSync(r.output_path, 'utf8')).toContain('태그,<u>글자</u> \\$5');
  });
});

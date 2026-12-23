/** 문서 수합: 엑셀 제출물의 전화 열이 숫자 칸이면 앞 0 이 빠진 채(1012345678) 결과 엑셀에 들어가던 것.
 *  엑셀은 숫자 칸의 앞 0 을 저장하지 않는다(표시 형식 0##-####-#### 로 010-1234-5678 로 보이는 칸도 값은 1012345678) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

async function sheet(path: string): Promise<string[][]> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  return [...xml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map((rm) => [...rm[1].matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map((m) => /<t[^>]*>([\s\S]*?)<\/t>/.exec(m[1] ?? '')?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(m[1] ?? '')?.[1] ?? ''));
}

type Cell = string | number | { v: number; s: number };
/** 손으로 짠 XLSX: 숫자 칸은 숫자로, 스타일 1 = 0##-####-#### */
async function rawXlsx(rows: Cell[][]): Promise<Buffer> {
  const zip = new JSZip();
  const sst: string[] = [];
  const rowsXml = rows.map((row, r) => `<row r="${r + 1}">${row.map((c, ci) => {
    const ref = `${String.fromCharCode(65 + ci)}${r + 1}`;
    if (typeof c === 'string') { sst.push(c); return `<c r="${ref}" t="s"><v>${sst.length - 1}</v></c>`; }
    return typeof c === 'number' ? `<c r="${ref}"><v>${c}</v></c>` : `<c r="${ref}" s="${c.s}"><v>${c.v}</v></c>`;
  }).join('')}</row>`).join('');
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="명단" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>');
  zip.file('xl/styles.xml', '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0##-####-####"/></numFmts><fonts count="1"><font><sz val="11"/><name val="맑은 고딕"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>');
  zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`);
  zip.file('xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sst.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('문서 수합: 엑셀 전화 열의 앞 0', () => {
  it('숫자 칸 전화(표시 형식 유무와 상관없이)는 0 을 붙여 전화 모양으로, 전화 요금·건수 열은 그대로', async () => {
    const dir = join(env.work, 'phone'); mkdirSync(dir, { recursive: true });
    const a = join(dir, '교육대상자_총무과.xlsx');
    writeFileSync(a, await rawXlsx([
      ['부서', '성명', '연락처', '사무실 전화', '전화 요금', '전화 상담 건수'],
      ['총무과', '김가온', { v: 1012345678, s: 1 }, 24501234, 21234567, 1234567890],
      ['총무과', '이한결', 1098765432, '02-450-5678', 30000, 12],
    ]));
    const b = join(dir, '교육대상자_세무과.csv');
    writeFileSync(b, '부서,성명,연락처,사무실 전화,전화 요금,전화 상담 건수\n세무과,박하늘,1055556666,314501234,45000,7\n');
    const r = await call('collect_gather', { paths: [a, b], roster: ['총무과', '세무과'] });
    const rows = await sheet(r.output_path);
    const col = (name: string) => rows[0].indexOf(name);
    const of = (person: string) => rows.find((x) => x[col('성명')] === person)!;
    expect(of('김가온')[col('연락처')]).toBe('010-1234-5678');
    expect(of('김가온')[col('사무실 전화')]).toBe('02-450-1234');
    expect(of('이한결')[col('연락처')]).toBe('010-9876-5432');
    expect(of('이한결')[col('사무실 전화')]).toBe('02-450-5678');
    expect(of('박하늘')[col('연락처')]).toBe('010-5555-6666');
    expect(of('박하늘')[col('사무실 전화')]).toBe('031-450-1234');
    // 값을 매기거나 센 열은 번호가 아니다
    expect(of('김가온')[col('전화 요금')]).toBe('21234567');
    expect(of('김가온')[col('전화 상담 건수')]).toBe('1234567890');
    expect(r.columns.find((c: { label: string }) => c.label === '전화 요금').total).toBe(21309567);
  });
});

/**
 * 97차 k17: 글을 글자 수(UTF-16 단위)로 자르는 자리가 두 칸짜리 글자(확장 한자 𠀀·그림 문자)의 가운데면 반쪽 글자가 남는다.
 * 반쪽 글자는 파일 이름에서 "�" 로 바뀌어 깨진 이름이 되고(맥 실측: "…가�.hwpx"), 응답에 실리면 앱이 그 줄을 고쳐 읽어야 했다.
 * 문서 글로 이름을 짓는 자리(문서 만들기의 제목 → 파일 이름, AI 결과 이름, 엑셀 시트 이름)와 발췌를 자르는 공용 함수를 본다
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { safeFileName } from '../src/core/output/index.js';
import { safeName } from '../src/core/ai/output.js';
import { buildXlsx } from '../src/core/excel/xlsx.js';
import { safeSheetName } from '../src/core/merge/concat-xlsx.js';
import { generateHwpx } from '../src/core/gongmun/index.js';
import { outOfNumber } from '../src/core/redact/cut.js';

const WIDE = '\u{20000}';
const whole = (s: string) => (s as string & { isWellFormed(): boolean }).isWellFormed();
const dir = mkdtempSync(join(tmpdir(), 'kordoc-half-char-'));

beforeAll(() => { process.env.KORDOC_AI_DATA_DIR = join(dir, 'data'); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('글자 수로 자른 이름에 반쪽 글자가 남지 않는다', () => {
  it('파일 이름: 80자째에 걸친 확장 한자는 통째로 뺀다', () => {
    const name = safeFileName(`${'가'.repeat(79)}${WIDE}끝`);
    expect(whole(name)).toBe(true);
    expect(name).toBe('가'.repeat(79));
    // 걸치지 않으면 그대로
    expect(safeFileName(`${'가'.repeat(78)}${WIDE}끝`)).toBe(`${'가'.repeat(78)}${WIDE}`);
  });

  it('AI 결과 이름(120자)·엑셀 시트 이름(31자)', () => {
    expect(safeName(`${'가'.repeat(119)}😀.xlsx`)).toBe('가'.repeat(119));
    expect(safeSheetName(`${'가'.repeat(30)}${WIDE}끝`)).toBe('가'.repeat(30));
  });

  it('결과 엑셀의 시트 이름: 같은 이름에 번호를 붙일 때도', async () => {
    const long = `${'가'.repeat(30)}${WIDE}끝`;
    const two = `${'나'.repeat(28)}${WIDE}`;
    const zip = await JSZip.loadAsync(await buildXlsx([{ name: long, rows: [['1']] }, { name: two, rows: [['1']] }, { name: two, rows: [['2']] }]));
    const names = [...(await zip.file('xl/workbook.xml')!.async('string')).matchAll(/<sheet name="([^"]*)"/g)].map((m) => m[1]);
    expect(names).toEqual(['가'.repeat(30), two, `${'나'.repeat(28)}_2`]);
  });

  it('문서 만들기: 제목 80자째에 확장 한자가 걸쳐도 만든 파일 이름이 깨지지 않는다', async () => {
    // 이름 한도(240바이트) 줄이기에 걸리지 않는 길이의 제목
    const title = `${'가온시 '.repeat(10)}${'보고서'.repeat(13)}${WIDE}끝`;
    const out = join(dir, 'out');
    const r = await generateHwpx({ markdown: `# ${title}\n\n1. 내용\n`, output_path: join(out, `${safeFileName(title)}.hwpx`) });
    expect(readdirSync(out)).toEqual([`${title.slice(0, 79)}.hwpx`]);
    expect(whole(r.output_path ?? '')).toBe(true);
  });
});

describe('발췌를 자를 자리', () => {
  it('두 칸짜리 글자의 가운데면 그 글자 바깥으로 옮긴다', () => {
    const text = `가나다${WIDE}라마바`;
    // 자리 4 가 확장 한자의 가운데
    expect(outOfNumber(text, 4, -1)).toBe(3);
    expect(outOfNumber(text, 4, 1)).toBe(5);
    expect(outOfNumber(text, 3, -1)).toBe(3);
    expect(outOfNumber(text, 5, 1)).toBe(5);
    expect(whole(text.slice(0, outOfNumber(text, 4, 1)))).toBe(true);
  });
});

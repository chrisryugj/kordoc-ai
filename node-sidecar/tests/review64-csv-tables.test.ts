/** 64차: 표 뽑기(tables_extract)가 CSV 를 받지 않았다(문서 화면의 표 뽑기는 CSV 에도 열려 있는데 늘 실패).
 *  CSV(쉼표·탭·세미콜론, UTF-8·CP949, 따옴표 안 줄바꿈)를 표 하나로 받아 다른 형식과 같은 결과(엑셀·CSV·마크다운·미리보기)로.
 *  큰 CSV(13만 줄)도 펼친 인자 없이, 크기 상한은 읽기 전에 한국어로 */

import { describe, it, expect } from 'vitest';
import { readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import iconv from 'iconv-lite';
import JSZip from 'jszip';
import { tempDir } from './tmp-dirs.js';
import { budget } from './cpu-time.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r64-csvtab-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { tablesExtract, MAX_CSV_BYTES } = await import('../src/core/excel/index.js');
const { csvDelimiter } = await import('../src/core/excel/csv.js');

const dir = tempDir('kordoc-ai-r64-csvtab-');
const put = (name: string, data: string | Buffer) => { const p = join(dir, name); writeFileSync(p, data); return p; };
const sheet1 = async (path: string) => (await JSZip.loadAsync(readFileSync(path))).file('xl/worksheets/sheet1.xml')!.async('string');

describe('표 뽑기: CSV', () => {
  it('쉼표 UTF-8, 따옴표 안 쉼표·줄바꿈 → 엑셀 한 시트, 자료표 미리보기', async () => {
    const src = put('명부.csv', '﻿성명,부서,메모\r\n홍길동,총무과,"1층, 민원실"\r\n김철수,재무과,"여러 줄\n메모"\r\n');
    const r = await tablesExtract({ path: src, format: 'xlsx', only_data: true, output_path: join(dir, '명부_표.xlsx') });
    expect(r.tables).toEqual([{ index: 1, kind: 'data', rows: 3, cols: 3, preview: [['성명', '부서', '메모'], ['홍길동', '총무과', '1층, 민원실'], ['김철수', '재무과', '여러 줄\n메모']] }]);
    const xml = await sheet1(r.output_path!);
    expect(xml).toContain('1층, 민원실');
    expect(xml).toContain('여러 줄\n메모');
    // 첫 줄은 머리(틀 고정)
    expect(xml).toContain('state="frozen"');
  });

  it('탭 구분 CP949 (엑셀이 저장한 꼴) → 한글이 깨지지 않는다', async () => {
    const src = put('탭.csv', iconv.encode('이름\t금액\r\n똠방각하\t1,000\r\n', 'cp949'));
    const r = await tablesExtract({ path: src, format: 'csv', output_path: join(dir, '탭_표.csv') });
    expect(r.tables[0].preview).toEqual([['이름', '금액'], ['똠방각하', '1,000']]);
    expect(readFileSync(r.output_path!, 'utf8')).toBe('﻿이름,금액\r\n똠방각하,"1,000"\r\n');
  });

  it('세미콜론 구분(소수점 쉼표) → 마크다운', async () => {
    const src = put('세미.csv', '품목;단가\n볼펜;1,5\n공책;2,25\n');
    const r = await tablesExtract({ path: src, format: 'md', output_path: join(dir, '세미_표.md') });
    expect(r.tables[0]).toMatchObject({ rows: 3, cols: 2, preview: [['품목', '단가'], ['볼펜', '1,5'], ['공책', '2,25']] });
    expect(readFileSync(r.output_path!, 'utf8')).toContain('공책');
  });

  it('구분자 고르기: 따옴표 안의 다른 구분자는 세지 않는다', () => {
    expect(csvDelimiter('a,b\n"x;y",z\n')).toBe(',');
    expect(csvDelimiter('a\tb\tc\n1\t"2,3"\t4\n')).toBe('\t');
    expect(csvDelimiter('a;b\n1,5;2\n')).toBe(';');
    expect(csvDelimiter('한 칸\n두 줄\n')).toBe(',');
  });

  it('빈 CSV 는 표 없음 (allow_empty 면 빈 목록)', async () => {
    const src = put('빈.csv', '\r\n\r\n');
    await expect(tablesExtract({ path: src, format: 'xlsx', output_path: join(dir, '빈.xlsx') })).rejects.toThrow('문서에서 표를 찾지 못했습니다.');
    expect(await tablesExtract({ path: src, format: 'xlsx', allow_empty: true })).toEqual({ tables: [] });
  });

  it('13만 줄 CSV → 엑셀 (펼친 인자 없이)', async () => {
    const N = 130_000;
    const src = put('큰명부.csv', ['행정기관명,수신자,경유', ...Array.from({ length: N }, (_, i) => `기관${i},수신${i},경유${i}`)].join('\n'));
    const r = await tablesExtract({ path: src, format: 'xlsx', output_path: join(dir, '큰명부_표.xlsx') });
    expect(r.tables[0]).toMatchObject({ rows: N + 1, cols: 3 });
    expect(r.tables[0].preview).toHaveLength(5);
    expect(await sheet1(r.output_path!)).toContain('기관129999');
  }, 60_000);

  it('엑셀 한 시트 한도(1,048,576행·16,384열)를 넘으면 엑셀로 만들기 전에 한국어로 거절 (CSV 로는 뽑는다)', async () => {
    const wide = put('넓은.csv', `${Array.from({ length: 20_000 }, (_, i) => `칸${i}`).join(',')}\n`);
    await expect(tablesExtract({ path: wide, format: 'xlsx', output_path: join(dir, '넓은.xlsx') })).rejects.toThrow(/엑셀 한 시트에 넣을 수 있는 1,048,576행·16,384열을 넘습니다/);
    const r = await tablesExtract({ path: wide, format: 'csv', output_path: join(dir, '넓은_표.csv') });
    expect(r.tables[0]).toMatchObject({ rows: 1, cols: 20_000 });
    const tall = put('백만.csv', 'a\n'.repeat(1_048_577));
    await expect(tablesExtract({ path: tall, format: 'xlsx', output_path: join(dir, '백만.xlsx') })).rejects.toThrow(/1,048,577행 1열이라 엑셀 한 시트/);
  }, 60_000);

  it('칸이 100만 개를 넘으면 표를 만들기 전에 한국어로 거절', async () => {
    const src = put('칸많음.csv', 'a,b\n'.repeat(500_001));
    await expect(tablesExtract({ path: src, format: 'md', output_path: join(dir, '칸많음.md') })).rejects.toThrow(/칸이 1,000,002개라 표로 뽑을 수 있는 1,000,000칸을 넘습니다/);
  }, 60_000);

  it('파일 크기 상한을 넘으면 읽기 전에 한국어로 거절', async () => {
    const src = put('너무큼.csv', '');
    // 구멍 난 파일: 디스크를 쓰지 않고 크기만 상한 + 1
    truncateSync(src, MAX_CSV_BYTES + 1);
    const t = Date.now();
    await expect(tablesExtract({ path: src, format: 'xlsx', output_path: join(dir, '너무큼.xlsx') })).rejects.toThrow(/CSV 파일이 너무 큽니다/);
    expect(Date.now() - t).toBeLessThan(budget(1000));
  });
});

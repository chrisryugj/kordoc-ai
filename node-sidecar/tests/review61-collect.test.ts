/** 61차 리뷰: 문서 수합
 *  M  사람 칸 이름이 "신청자"면 같은 부서 세 사람의 같은 서식(내려받기 번호)을 한 문서의 판으로 보아 합계 10이 7 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { buildXlsx as buildTestXlsx } from './fixtures/xlsx-build.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let n = 0;
const fresh = () => { const d = join(env.work, `c61-${n++}`); mkdirSync(d, { recursive: true }); return d; };
beforeAll(() => { env = setupEnv(); });

const form = (who: string, count: number, label = '신청자') => `# 교육 신청서\n\n| 항목 | 기재 |\n| --- | --- |\n| ${label} | ${who} |\n| 직급 | 주무관 |\n| 희망과정 | 문서 실무 |\n| 신청 인원 | ${count} |\n`;
const now = Date.now() / 1000;
/** 한글 신청서 하나 (at: 몇 초 전에 고친 것으로) */
async function doc(path: string, md: string, ago: number) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
  utimesSync(path, now - ago, now - ago);
  return path;
}
const totalOf = (r: { columns: Array<{ label: string; total?: number }> }, label: string) => r.columns.find((c) => c.label === label)?.total;
/** 결과 엑셀 첫 시트의 줄 (칸 글) */
async function sheetRows(path: string): Promise<string[][]> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  return [...xml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map((m) => [...m[1].matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)]
    .map((c) => /<t[^>]*>([\s\S]*?)<\/t>/.exec(c[1] ?? '')?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(c[1] ?? '')?.[1] ?? ''));
}

describe('61차: 사람 칸 이름이 "신청자"·"신청인"이어도 사람마다 센다', () => {
  it.each(['신청자', '신청인', '참석자'])('같은 부서 세 사람이 같은 이름(내려받기 번호)으로 낸 신청서: %s', async (label) => {
    const d = fresh();
    const a = join(d, '제출', '총무과');
    const paths = [
      await doc(join(a, '교육신청서.hwpx'), form('홍길동', 1, label), 300),
      await doc(join(a, '교육신청서 (1).hwpx'), form('김가온', 2, label), 200),
      await doc(join(a, '교육신청서 (2).hwpx'), form('박하늘', 3, label), 100),
      await doc(join(d, '제출', '기획예산과', '교육신청서.hwpx'), form('이나라', 4, label), 50),
    ];
    const r = await call('collect_gather', { paths, roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(10);
    expect(r.submissions).toBe(4);
  }, 60_000);

  it('같은 사람이 고쳐 다시 낸 판은 여전히 뒤 판만 센다', async () => {
    const d = fresh();
    const a = join(d, '제출', '총무과');
    const paths = [
      await doc(join(a, '교육신청서.hwpx'), form('홍길동', 1), 300),
      await doc(join(a, '교육신청서_수정.hwpx'), form('홍길동', 5), 100),
      await doc(join(d, '제출', '기획예산과', '교육신청서.hwpx'), form('이나라', 4), 50),
    ];
    const r = await call('collect_gather', { paths, roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(9);
    expect(r.submissions).toBe(2);
  }, 60_000);
});

describe('61차: 부서를 모르는 제출물도 같은 사람이 고쳐 낸 판은 가린다', () => {
  it('명단·부서 칸 없는 개인 신청서를 같은 사람이 고쳐 다시 내면 뒤 판만 (3+1 = 4, 옛 판은 6)', async () => {
    const d = fresh();
    const paths = [
      await doc(join(d, '받은편지', '신청서_김가온.hwpx'), form('김가온', 2, '성명'), 300),
      await doc(join(d, '받은편지', '신청서_김가온_수정.hwpx'), form('김가온', 3, '성명'), 100),
      await doc(join(d, '받은편지', '신청서_박하늘.hwpx'), form('박하늘', 1, '성명'), 50),
    ];
    const r = await call('collect_gather', { paths, output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(4);
    expect(r.submissions).toBe(2);
    const rows = await sheetRows(r.output_path);
    expect(rows.find((x) => x[0] === '신청서_김가온.hwpx')?.join(' ')).toMatch(/같은 사람이 나중에 낸 신청서_김가온_수정\.hwpx/);
  }, 60_000);

  it('부서 폴더 하나에만 든 판도 (공통 폴더라 부서를 모름) 뒤 판만', async () => {
    const d = fresh();
    const a = join(d, '제출', '총무과');
    const paths = [
      await doc(join(a, '교육신청서.hwpx'), form('홍길동', 1), 300),
      await doc(join(a, '교육신청서_수정.hwpx'), form('홍길동', 5), 100),
    ];
    const r = await call('collect_gather', { paths, roster: ['총무과'], output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(5);
  }, 60_000);

  it('사람도 부서도 모르면 판을 가리지 않고 모두 센다', async () => {
    const d = fresh();
    const plain = (n: number) => `# 교육 신청서\n\n| 항목 | 기재 |\n| --- | --- |\n| 직급 | 주무관 |\n| 희망과정 | 문서 실무 |\n| 신청 인원 | ${n} |\n`;
    const paths = [
      await doc(join(d, '받은편지', '교육신청서.hwpx'), plain(2), 300),
      await doc(join(d, '받은편지', '교육신청서 (1).hwpx'), plain(3), 100),
    ];
    const r = await call('collect_gather', { paths, output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(5);
  }, 60_000);
});

describe('61차: 엑셀 제출물의 백분율 칸은 엑셀 화면 그대로', () => {
  it('집행률 85% 를 0.85 로 옮기지 않는다 (숫자 칸·합계는 그대로)', async () => {
    const d = fresh();
    const pct = { v: 0.85, s: 2 };
    const head = ['부서', '담당자', '집행률', '금액'];
    const paths = [join(d, '실적_총무과.xlsx'), join(d, '실적_기획예산과.xlsx')];
    writeFileSync(paths[0], await buildTestXlsx([{ name: '제출', rows: [head, ['총무과', '홍길동', pct, { v: 1234567, s: 3 }]] }]));
    writeFileSync(paths[1], await buildTestXlsx([{ name: '제출', rows: [head, ['기획예산과', '김가온', { v: 0.9, s: 2 }, 2000]] }]));
    const r = await call('collect_gather', { paths, roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    const rows = await sheetRows(r.output_path);
    const at = rows[0].indexOf('집행률');
    expect(rows.slice(1, 3).map((x) => x[at])).toEqual(['85%', '90%']);
    expect(totalOf(r, '집행률')).toBeUndefined();
    expect(totalOf(r, '금액')).toBe(1236567);
  }, 60_000);
});

describe('61차: 결과 엑셀 칸은 엑셀 한도(32,767자) 안', () => {
  it('제출 CSV 한 칸의 4만 자 추진 내용을 한도 안에서 자르고 잘랐다고 적는다', async () => {
    const d = fresh();
    const long = '가온시 민원 응대 개선 추진 내용 '.repeat(2400).slice(0, 40_000);
    const csv = join(d, '추진실적_총무과.csv');
    writeFileSync(csv, `부서,담당자,추진 내용,인원\r\n총무과,홍길동,"${long}",3\r\n`);
    const r = await call('collect_gather', { paths: [csv], roster: ['총무과'], output_dir: join(d, 'out') });
    const rows = await sheetRows(r.output_path);
    const cell = rows[1][rows[0].indexOf('추진 내용')];
    expect(cell.length).toBeLessThanOrEqual(32_767);
    expect(cell.startsWith(long.slice(0, 1000))).toBe(true);
    expect(cell).toMatch(/32,767자를 넘어 뒤를 잘랐습니다/);
  }, 60_000);

  it('자르는 자리에 두 칸짜리 글자가 걸리면 반으로 자르지 않는다', async () => {
    const { buildXlsx } = await import('../src/core/excel/xlsx.js');
    const s = '😀'.repeat(20_000);
    const zip = await JSZip.loadAsync(await buildXlsx([{ name: '시트', rows: [[s]] }]));
    const t = /<t[^>]*>([\s\S]*?)<\/t>/.exec(await zip.file('xl/worksheets/sheet1.xml')!.async('string'))![1];
    expect(t.length).toBeLessThanOrEqual(32_767);
    expect(t.isWellFormed()).toBe(true);
  });
});

describe('61차: 동·국·실·과로 끝나는 사람 이름을 부서로 짐작하지 않는다', () => {
  it('명단 없이 "신청서_홍길동" 은 부서를 비워 두고, "신청서_가온동" 은 그대로 가온동', async () => {
    const d = fresh();
    const paths = [
      await doc(join(d, '신청서_홍길동.hwpx'), form('홍길동', 2, '성명'), 300),
      await doc(join(d, '신청서_가온동.hwpx'), form('김가온', 1, '성명'), 100),
    ];
    const r = await call('collect_gather', { paths, output_dir: join(d, 'out') });
    const rows = await sheetRows(r.output_path);
    const deptOf = (file: string) => rows.find((x) => x[0] === file)?.[1];
    expect(deptOf('신청서_홍길동.hwpx')).toBe('');
    expect(deptOf('신청서_가온동.hwpx')).toBe('가온동');
  }, 60_000);
});

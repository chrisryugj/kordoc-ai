/** 부서를 모르는 동명이인 — 개인 신청서 "신청서_김가온.hwpx"·"신청서_김가온_수정.hwpx" 를 낸 사람이 이름만 같은 다른 사람이어도(생년월일이 다름)
 *  한 사람의 판으로 묶어 앞 문서를 합계에서 뺐다. 사람을 가리는 칸(생년월일·주민등록번호·사번)이 두 글자 넘게 다르면 묶지 않고 둘 다 넣고 알린다.
 *  연락처·전자우편을 고친 판, 생년월일 한 글자를 바로잡은 판, 적는 꼴만 바꾼 판은 전처럼 뒤 판만 센다 (r97 6회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let n = 0;
const fresh = () => { const d = join(env.work, `c97f-${n++}`); mkdirSync(d, { recursive: true }); return d; };
beforeAll(() => { env = setupEnv(); });

const form = (who: string, count: number, more: Record<string, string>) => `# 교육 신청서\n\n| 항목 | 기재 |\n| --- | --- |\n| 성명 | ${who} |\n${Object.entries(more).map(([k, v]) => `| ${k} | ${v} |\n`).join('')}| 희망과정 | 문서 실무 |\n| 신청 인원 | ${count} |\n`;
const now = Date.now() / 1000;
async function doc(path: string, md: string, ago: number) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
  utimesSync(path, now - ago, now - ago);
  return path;
}
const totalOf = (r: { columns: Array<{ label: string; total?: number }> }, label: string) => r.columns.find((c) => c.label === label)?.total;
async function sheetText(path: string): Promise<string> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  return [(await zip.file('xl/sharedStrings.xml')?.async('string')) ?? '', (await zip.file('xl/worksheets/sheet1.xml')!.async('string'))].join('\n');
}

describe('부서를 모르는 개인 신청서: 이름이 같은 다른 사람', () => {
  const cases: Array<[string, Record<string, string>, Record<string, string>]> = [
    ['생년월일이 다르다', { 생년월일: '1990. 1. 1.' }, { 생년월일: '1985. 7. 23.' }],
    ['사번이 다르다', { 사번: '20190123' }, { 사번: '20220457' }],
    ['주민등록번호가 다르다', { 주민등록번호: '900101-1234567' }, { 주민등록번호: '850723-1234567' }],
  ];
  it.each(cases)('%s: 둘 다 넣고 알린다', async (_name, first, second) => {
    const d = fresh();
    const paths = [
      await doc(join(d, '받은편지', '신청서_김가온.hwpx'), form('김가온', 2, first), 300),
      await doc(join(d, '받은편지', '신청서_김가온_수정.hwpx'), form('김가온', 3, second), 100),
      await doc(join(d, '받은편지', '신청서_박하늘.hwpx'), form('박하늘', 1, first), 50),
    ];
    const r = await call('collect_gather', { paths, output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(6);
    expect(r.submissions).toBe(3);
    const text = await sheetText(r.output_path);
    expect(text).toContain('이름이 같은 다른 사람으로 보여 둘 다 넣었습니다');
    expect(text).not.toContain('나중에 낸');
  }, 60_000);

  const same: Array<[string, Record<string, string>, Record<string, string>]> = [
    ['사람을 가리는 칸이 같다', { 생년월일: '1990. 1. 1.', 연락처: '010-1234-5678' }, { 생년월일: '1990.01.01', 연락처: '01012345678' }],
    ['연락처만 고쳤다', { 생년월일: '1990. 1. 1.', 연락처: '02-450-7114' }, { 생년월일: '1990. 1. 1.', 연락처: '010-1234-5678' }],
    ['생년월일 한 글자를 바로잡았다', { 생년월일: '1990. 1. 1.' }, { 생년월일: '1990. 1. 11.' }],
    ['앞 판은 생년월일을 비웠다', { 생년월일: '' }, { 생년월일: '1990. 1. 1.' }],
    ['사람을 가리는 칸이 없다', {}, {}],
    ['생년월일을 여섯 자리에서 고쳐 적었다', { 생년월일: '900101' }, { 생년월일: '1990. 1. 1.' }],
    ['생년월일을 두 자리 연도에서 고쳐 적었다', { 생년월일: '90. 1. 1.' }, { 생년월일: '1990. 1. 1.' }],
    ['생년월일을 나중에 적었다', { 생년월일: '추후 기재' }, { 생년월일: '1990. 1. 1.' }],
    ['주민등록번호 뒷자리를 가려 다시 냈다', { 주민등록번호: '900101-1234567' }, { 주민등록번호: '900101-1******' }],
    ['사람 칸이 아닌 발생일·심사번호가 다르다', { 발생일: '2026. 12. 1.', 심사번호: '2026-0012' }, { 발생일: '2026. 12. 12.', 심사번호: '2026-0034' }],
    ['생년월일이 같고 연락처와 전자우편을 고쳤다', { 생년월일: '1990. 1. 1.', 연락처: '010-1234-5678', 전자우편: 'gaon1@gaon.example' }, { 생년월일: '1990. 1. 1.', 연락처: '010-9876-5432', 전자우편: 'kim.g@gaon.example' }],
    ['2000년대생 생년월일을 고쳐 적었다', { 생년월일: '000315' }, { 생년월일: '2000. 3. 15.' }],
    ['생년월일에 나이를 덧붙였다', { 생년월일: '1990. 1. 1.(만 36세)' }, { 생년월일: '1990. 1. 1.' }],
    ['사번의 줄표를 뺐다', { 사번: '19-3-27' }, { 사번: '19327' }],
    ['주민등록번호를 앞자리만 적었다가 다 적었다', { 주민등록번호: '900101' }, { 주민등록번호: '900101-1234567' }],
    ['연락처와 전자우편이 모두 바뀌었다 (사람을 가리는 칸이 없다)', { 연락처: '450-7114', 전자우편: 'chongmu@gaon.example' }, { 연락처: '010-9876-5432', 전자우편: 'kim.g@gaon.example' }],
    ['생년월일 한 글자와 연락처를 고쳤다', { 생년월일: '1990. 1. 1.', 연락처: '450-7114' }, { 생년월일: '1990. 1. 2.', 연락처: '02-450-7114(내선 12)' }],
    ['생년월일 칸에 주민등록번호 앞자리를 적었다', { 생년월일: '900101-1' }, { 생년월일: '1990. 1. 1.' }],
    ['생년월일을 연도만 적었다가 다 적었다', { 생년월일: '1990년생' }, { 생년월일: '1990. 1. 1.' }],
    ['사번 토막의 앞 0 을 뺐다', { 사번: '2019-0123' }, { 사번: '2019-123' }],
    ['전자우편 대소문자와 연락처 한 자리를 고쳤다', { 연락처: '010-1234-5678', 전자우편: 'Gaon@gaon.example' }, { 연락처: '010-1234-5679', 전자우편: 'gaon@gaon.example' }],
  ];
  it.each(same)('%s: 같은 사람의 고친 판이라 뒤 판만', async (_name, first, second) => {
    const d = fresh();
    const paths = [
      await doc(join(d, '받은편지', '신청서_김가온.hwpx'), form('김가온', 2, first), 300),
      await doc(join(d, '받은편지', '신청서_김가온_수정.hwpx'), form('김가온', 3, second), 100),
    ];
    const r = await call('collect_gather', { paths, output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(3);
    expect(r.submissions).toBe(1);
    expect(await sheetText(r.output_path)).toContain('같은 사람이 나중에 낸 신청서_김가온_수정.hwpx');
  }, 60_000);

  it('세 문서: 같은 사람의 두 판과 다른 사람 하나', async () => {
    const d = fresh();
    const paths = [
      await doc(join(d, '받은편지', '신청서_김가온.hwpx'), form('김가온', 2, { 생년월일: '1990. 1. 1.' }), 300),
      await doc(join(d, '받은편지', '신청서_김가온_수정.hwpx'), form('김가온', 3, { 생년월일: '1990. 1. 1.' }), 200),
      await doc(join(d, '받은편지', '신청서_김가온_최종.hwpx'), form('김가온', 5, { 생년월일: '1985. 7. 23.' }), 100),
    ];
    const r = await call('collect_gather', { paths, output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(8);
    expect(r.submissions).toBe(2);
  }, 60_000);

  it('다른 사람의 문서 뒤에 같은 사람의 두 판 (뺀 판의 값을 비운 뒤에도 사람을 가린다)', async () => {
    const d = fresh();
    const paths = [
      await doc(join(d, '받은편지', '신청서_김가온.hwpx'), form('김가온', 2, { 생년월일: '1990. 1. 1.' }), 300),
      await doc(join(d, '받은편지', '신청서_김가온_수정.hwpx'), form('김가온', 3, { 생년월일: '1985. 7. 23.' }), 200),
      await doc(join(d, '받은편지', '신청서_김가온_최종.hwpx'), form('김가온', 5, { 생년월일: '1985. 7. 23.' }), 100),
    ];
    const r = await call('collect_gather', { paths, output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(7);
    expect(r.submissions).toBe(2);
  }, 60_000);

  it('한 글자씩 고쳐 간 세 판은 한 사람이다', async () => {
    const d = fresh();
    const paths = [
      await doc(join(d, '받은편지', '신청서_김가온.hwpx'), form('김가온', 2, { 생년월일: '1990. 1. 12.' }), 300),
      await doc(join(d, '받은편지', '신청서_김가온_수정.hwpx'), form('김가온', 3, { 생년월일: '1990. 1. 2.' }), 200),
      await doc(join(d, '받은편지', '신청서_김가온_최종.hwpx'), form('김가온', 5, { 생년월일: '1990. 1. 1.' }), 100),
    ];
    const r = await call('collect_gather', { paths, output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(5);
    expect(r.submissions).toBe(1);
  }, 60_000);

  it('부서를 아는 제출물은 담당자 연락처가 바뀌어도 판이다', async () => {
    const d = fresh();
    const a = join(d, '제출', '총무과');
    const md = (phone: string, mail: string, count: number) => `# 교육 수요 조사서\n\n| 항목 | 기재 |\n| --- | --- |\n| 담당자 | 김가온 |\n| 연락처 | ${phone} |\n| 전자우편 | ${mail} |\n| 신청 인원 | ${count} |\n`;
    const paths = [
      await doc(join(a, '조사서.hwpx'), md('02-450-7114', 'chongmu@gaon.example', 2), 300),
      await doc(join(a, '조사서_수정.hwpx'), md('010-1234-5678', 'gaon@gaon.example', 5), 100),
      await doc(join(d, '제출', '기획예산과', '조사서.hwpx'), md('02-450-7200', 'plan@gaon.example', 4), 50),
    ];
    const r = await call('collect_gather', { paths, roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(9);
  }, 60_000);
});

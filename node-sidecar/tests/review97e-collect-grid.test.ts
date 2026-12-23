/** 문서 수합: 머리 줄 없이 "이름표 | 값 | 이름표 | 값" 으로 짠 서식(4열)을 명단 표로 읽던 것.
 *  첫 줄(부서명 | 총무과 | 담당자 | 김가온)이 열 이름이 되어 결과 엑셀에 "총무과"·"김가온" 열이 생기고 참석 인원 합계가 빠졌다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

/** 수합 시트의 줄들 (값만) */
async function sheet(path: string): Promise<string[][]> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  return [...xml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map((rm) => [...rm[1].matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map((m) => /<t[^>]*>([\s\S]*?)<\/t>/.exec(m[1] ?? '')?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(m[1] ?? '')?.[1] ?? ''));
}
const hwpx = async (p: string, md: string) => writeFileSync(p, Buffer.from(await markdownToHwpx(md, {})));
const ROSTER = ['총무과', '세무과', '기획예산과'];
const PEOPLE: Array<[string, string, string, string]> = [['총무과', '김가온', '3명', '1,200,000원'], ['세무과', '박하늘', '2명', '800,000원'], ['기획예산과', '이한결', '4명', '500,000원']];

describe('문서 수합: 이름표 | 값 | 이름표 | 값 서식', () => {
  it('부서마다 첫 줄 값이 다른 4열 서식은 명단이 아니라 한 문서 = 한 줄로 읽는다', async () => {
    const dir = join(env.work, 'grid'); mkdirSync(dir, { recursive: true });
    const paths: string[] = [];
    for (const [dept, person, n, cost] of PEOPLE) {
      const p = join(dir, `참석조사_${dept}.hwpx`);
      await hwpx(p, `# 참석 조사서\n\n| 부서명 | ${dept} | 담당자 | ${person} |\n| --- | --- | --- | --- |\n| 참석 여부 | 참석 | 참석 인원 | ${n} |\n| 행사일 | 2026. 12. 24. | 소요 예산 | ${cost} |\n`);
      paths.push(p);
    }
    const r = await call('collect_gather', { paths, roster: ROSTER });
    const rows = await sheet(r.output_path);
    const head = rows[0];
    // 값이 열 이름이 되지 않는다
    for (const bad of ['총무과', '김가온', '세무과', '박하늘', '참석']) expect(head).not.toContain(bad);
    expect(head).toEqual(expect.arrayContaining(['부서명', '담당자', '참석 여부', '참석 인원', '행사일', '소요 예산']));
    const col = (name: string) => head.indexOf(name);
    // 부서마다 한 줄, 그 부서의 값이 제 열에
    for (const [dept, person, n, cost] of PEOPLE) {
      const row = rows.find((x) => x[1] === dept)!;
      expect([row[col('담당자')], row[col('참석 인원')], row[col('소요 예산')]]).toEqual([person, n, cost]);
    }
    expect(rows.filter((x) => ROSTER.includes(x[1]))).toHaveLength(3);
    expect(r.columns.find((c: { label: string }) => c.label === '참석 인원').total).toBe(9);
    expect(r.columns.find((c: { label: string }) => c.label === '소요 예산').total).toBe(2500000);
  });

  it('한 부서만 낸 4열 서식도 자료 줄에 이름표(연락처·비고)가 있으면 명단으로 읽지 않는다', async () => {
    const dir = join(env.work, 'grid1'); mkdirSync(dir, { recursive: true });
    const p = join(dir, '참석조사_총무과.hwpx');
    await hwpx(p, '# 참석 조사서\n\n| 부서명 | 총무과 | 담당자 | 김가온 |\n| --- | --- | --- | --- |\n| 참석 여부 | 참석 | 참석 인원 | 3명 |\n| 연락처 | 02-450-1234 | 비고 | 없음 |\n');
    const r = await call('collect_gather', { paths: [p], roster: ROSTER });
    const rows = await sheet(r.output_path);
    expect(rows[0]).not.toContain('김가온');
    expect(rows.filter((x) => x[1] === '총무과')).toHaveLength(1);
    expect(rows.find((x) => x[1] === '총무과')![rows[0].indexOf('참석 인원')]).toBe('3명');
  });

  it('연번 없는 명단 표(성명 | 직급 | 희망 과정 | 인원)는 그대로 줄마다 읽는다', async () => {
    const dir = join(env.work, 'list'); mkdirSync(dir, { recursive: true });
    const a = join(dir, '명단_총무과.hwpx'); const b = join(dir, '명단_세무과.hwpx');
    await hwpx(a, '# 교육 신청 명단\n\n| 성명 | 직급 | 희망 과정 | 인원 |\n| --- | --- | --- | --- |\n| 김가온 | 주무관 | 엑셀 기초 | 1 |\n| 이한결 | 팀장 | 한글 문서 | 2 |\n| 최바다 | 주무관 | 엑셀 기초 | 1 |\n');
    await hwpx(b, '# 교육 신청 명단\n\n| 성명 | 직급 | 희망 과정 | 인원 |\n| --- | --- | --- | --- |\n| 박하늘 | 주무관 | 엑셀 기초 | 3 |\n| 정누리 | 주무관 | 한글 문서 | 1 |\n');
    const r = await call('collect_gather', { paths: [a, b], roster: ROSTER });
    const rows = await sheet(r.output_path);
    expect(rows[0]).toEqual(expect.arrayContaining(['성명', '직급', '희망 과정', '인원']));
    expect(rows.filter((x) => ROSTER.includes(x[1]))).toHaveLength(5);
    expect(r.columns.find((c: { label: string }) => c.label === '인원').total).toBe(8);
  });
});

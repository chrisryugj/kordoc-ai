/** 문서 수합: 날짜 하나가 열 이름인 참석 명단 — "성명 | 2026. 12. 24. | 소속 | 비고"(이름·소속이 인쇄되고 날짜 열에 참석·불참을 적는 표)를
 *  6회차의 짝 꼴 판정이 "이름표 | 값" 서식으로 읽어 사람 이름이 열 이름이 되고 부서마다 한 줄만 남았다 (r97 8회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let n = 0;
const fresh = () => { const d = join(env.work, `c97h-${n++}`); mkdirSync(d, { recursive: true }); return d; };
beforeAll(() => { env = setupEnv(); });

async function sheet(path: string): Promise<string[][]> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  return [...xml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map((rm) => [...rm[1].matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map((m) => /<t[^>]*>([\s\S]*?)<\/t>/.exec(m[1] ?? '')?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(m[1] ?? '')?.[1] ?? ''));
}
const DEPTS = ['총무과', '세무과'];
async function gather(make: (dept: string, i: number) => string): Promise<string[][]> {
  const dir = fresh();
  const paths: string[] = [];
  for (const [i, dept] of DEPTS.entries()) {
    const p = join(dir, `회신_${dept}.hwpx`);
    writeFileSync(p, Buffer.from(await markdownToHwpx(make(dept, i), {})));
    paths.push(p);
  }
  const r = await call('collect_gather', { paths, roster: DEPTS, output_dir: join(dir, 'out') });
  return sheet(r.output_path);
}
describe('문서 수합: 날짜 하나가 열 이름인 명단', () => {
  const lists: Array<[string, (dept: string, i: number) => string]> = [
    ['참석 명단: 이름·소속이 인쇄되고 날짜 열에 참석·불참', (_d, i) => `| 성명 | 2026. 12. 24. | 소속 | 비고 |\n| --- | --- | --- | --- |\n| 김가온 | ${i ? '참석' : '불참'} | 기획팀 |  |\n| 이나래 | 참석 | 운영팀 | ${i ? '늦음' : ''} |\n`],
    ['과정별 참석: 과정·장소가 인쇄되고 장소가 줄마다 다름', (_d, i) => `| 과정 | 2026. 12. 24. | 장소 | 비고 |\n| --- | --- | --- | --- |\n| 엑셀 기초 | ${i ? '참석' : '불참'} | 전산교육장 |  |\n| 한글 문서 | 참석 | 대회의실 |  |\n`],
  ];
  it.each(lists)('%s: 줄마다 읽는다', async (_name, make) => {
    const rows = await gather(make);
    expect(rows[0]).toContain('2026. 12. 24.');
    for (const bad of ['김가온', '이나래', '엑셀 기초', '전산교육장']) expect(rows[0]).not.toContain(bad);
    expect(rows.slice(1).filter((x) => x.some((c) => c === '참석' || c === '불참'))).toHaveLength(4);
  }, 60_000);

  // 값 자리의 이름표 낱말을 다 본 첫 고침은 독립 검증에서 아래 서식들이 명단으로 읽혔다(값이 "주소"·"연락처"·"직급")
  const forms: Array<[string, string]> = [
    ['값이 글', '| 행사명 | 가온 한마당 | 일시 | 2026. 12. 24. |'],
    ['값이 "주소"', '| 조사 항목 | 주소 | 기준일 | 2026. 12. 1. |'],
    ['값이 "연락처"', '| 변경 항목 | 연락처 | 변경일 | 2026. 12. 24. |'],
    ['값이 "직급"', '| 교육 대상 | 직급 | 교육일 | 2026. 12. 24. |'],
  ];
  it.each(forms)('첫 줄이 인쇄 값인 4열 서식(%s)은 전처럼 한 문서 = 한 줄이다', async (_name, first) => {
    const people: Record<string, [string, string, string]> = { 총무과: ['김가온', '3명', '1,200,000원'], 세무과: ['박하늘', '2명', '800,000원'] };
    const rows = await gather((dept) => `${first}\n| --- | --- | --- | --- |\n| 참석 부서 | ${dept} | 참석 인원 | ${people[dept][1]} |\n| 인솔자 | ${people[dept][0]} | 소요 예산 | ${people[dept][2]} |\n`);
    expect(rows[0]).toEqual(expect.arrayContaining(['참석 인원', '인솔자', '소요 예산']));
    expect(rows.filter((x) => DEPTS.includes(x[1]))).toHaveLength(2);
  }, 60_000);

  it('끝 열이 "서명" 인 참석 명단도 줄마다 읽는다', async () => {
    const rows = await gather((_d, i) => `| 성명 | 2026. 12. 24. | 소속 | 서명 |\n| --- | --- | --- | --- |\n| 김가온 | ${i ? '참석' : '불참'} | 기획팀 |  |\n| 이나래 | 참석 | 운영팀 |  |\n`);
    expect(rows[0]).toContain('2026. 12. 24.');
    expect(rows[0]).not.toContain('김가온');
  }, 60_000);
});

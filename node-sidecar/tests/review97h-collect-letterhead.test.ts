/** 문서 수합: 공문 두문 표는 명단이 아니다 — 온나라 결재 문서 본문의 첫 표(표어 / 로고 그림 | 기관 이름 / 수신 / (경유) / 제목)를 연번 없는 명단으로
 *  읽어, 같은 기관의 부서들이 낸 회신 공문이 기관 이름을 열 이름으로 한 세 줄(수신·경유·제목)씩으로 들어갔다. 본문에 진짜 명단 표가 있어도
 *  두문 표가 줄이 더 많으면 그 표가 빠졌다 (r97 8회차: 실제 공문·서식 967개의 표를 판정 함수에 넣어 찾았다. 실제 공문 430개 가운데 57개) */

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
// 온나라 결재 문서 본문의 두문 표: 로고 그림 칸은 문서를 읽으면 "!image (image_001.png)" 글로 온다
const HEAD_TABLE = (dept: string, title = '참석 조사 회신') => `| !image (image_001.png) | 가 온 시 | !image (image_002.png) |\n| --- | --- | --- |\n| 수신 | 총무과장 |  |\n| (경유) |  |  |\n| 제목 | ${dept} ${title} |  |\n`;

describe('문서 수합: 공문 두문 표는 명단이 아니다', () => {
  it('같은 기관의 회신 공문: 한 문서 = 한 줄', async () => {
    const rows = await gather((dept) => `${HEAD_TABLE(dept)}\n참석 인원을 다음과 같이 회신합니다.\n`);
    // 두문 표가 명단이면 그림 칸이 열 이름이 된다
    expect(rows[0]).not.toContain('!image (image_001.png)');
    expect(rows[0]).toContain('제목');
    expect(rows.filter((x) => DEPTS.includes(x[1]))).toHaveLength(2);
    expect(rows.flat()).toContain('세무과 참석 조사 회신');
  }, 60_000);

  it('두문 표 아래의 진짜 명단 표를 읽는다 (두문 표보다 줄이 적어도)', async () => {
    const rows = await gather((dept, i) => `${HEAD_TABLE(dept, '교육 참석자 명단 제출')}\n| 성명 | 직급 | 희망 과정 | 비고 |\n| --- | --- | --- | --- |\n| 김${dept[0]}온 | 주무관 | 엑셀 기초 |  |\n| 이${dept[0]}래 | 주무관 | 한글 문서 | ${i ? '오후' : ''} |\n`);
    expect(rows[0]).toEqual(expect.arrayContaining(['성명', '직급', '희망 과정']));
    expect(rows[0]).not.toContain('!image (image_001.png)');
    expect(rows.filter((x) => DEPTS.includes(x[1]))).toHaveLength(4);
  }, 60_000);

  // 줄 이름만 보고 두문 표로 읽은 첫 고침은 독립 검증에서 아래 명단들이 한 문서 = 한 줄로 읽혔다
  const rosters: Array<[string, (dept: string) => string, string[]]> = [
    ['수발신 대장', (d) => `| 구분 | 문서번호 | 제목 | 일자 |\n| --- | --- | --- | --- |\n| 수신 | ${d}-101 | 교육 안내 | 12. 1. |\n| 발신 | ${d}-102 | 회신 | 12. 2. |\n| 수신 | ${d}-103 | 일정 변경 | 12. 3. |\n`, ['구분', '문서번호', '제목', '일자']],
    ['공문 점검표', (d) => `| 점검 항목 | 적정 여부 | 의견 |\n| --- | --- | --- |\n| 수신 | 적정 |  |\n| 제목 | 적정 |  |\n| 붙임 | 부적정 | ${d} 누락 |\n`, ['점검 항목', '적정 여부', '의견']],
    ['메일 발송 대장', (d) => `| 구분 | 받는 사람 | 메일 제목 | 발송일 |\n| --- | --- | --- | --- |\n| 수신 | ${d}장 | 교육 안내 | 12. 1. |\n| 참조 | 팀장 | 교육 안내 | 12. 1. |\n| 수신 | ${d}장 | 일정 변경 | 12. 3. |\n`, ['구분', '받는 사람', '메일 제목', '발송일']],
    ['구분 열에 제목 줄이 든 명단', (d) => `| 구분 | 내용 | 담당 | 기한 |\n| --- | --- | --- | --- |\n| 제목 | ${d} 안내문 | 김${d[0]}온 | 12. 24. |\n| 수신 | ${d} 직원 | 이${d[0]}래 | 12. 26. |\n`, ['구분', '내용', '기한']],
  ];
  it.each(rosters)('%s: 그대로 줄마다 읽는다', async (_name, make, head) => {
    const rows = await gather(make);
    expect(rows[0]).toEqual(expect.arrayContaining(head));
    expect(rows.filter((x) => DEPTS.includes(x[1])).length).toBeGreaterThanOrEqual(4);
  }, 60_000);
});

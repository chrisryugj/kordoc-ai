/** 문서 수합: 첫 줄이 모든 부서에 같은 인쇄 값인 "이름표 | 값 | 이름표 | 값" 서식 — 5회차는 첫 줄(열 이름으로 읽은 줄)이 제출물마다 다를 때만
 *  4열 서식으로 가렸다. 첫 줄이 "행사명 | 가온 한마당 | 일시 | 2026. 12. 24." 처럼 서식에 인쇄된 값이면 부서마다 같아서 여전히 명단으로 읽혀
 *  "가온 한마당"·"2026. 12. 24." 가 열 이름이 되고 참석 인원 합계가 빠졌다. 첫 줄의 값 자리에 값 꼴(날짜·시각·전화·단위 붙은 수)이 있으면
 *  그 줄은 열 이름 줄이 아니다 (r97 6회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

async function sheet(path: string): Promise<string[][]> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  return [...xml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map((rm) => [...rm[1].matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map((m) => /<t[^>]*>([\s\S]*?)<\/t>/.exec(m[1] ?? '')?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(m[1] ?? '')?.[1] ?? ''));
}
const hwpx = async (p: string, md: string) => writeFileSync(p, Buffer.from(await markdownToHwpx(md, {})));
const ROSTER = ['총무과', '세무과', '기획예산과'];
const PEOPLE: Array<[string, string, string, string]> = [['총무과', '김가온', '3명', '1,200,000원'], ['세무과', '박하늘', '2명', '800,000원'], ['기획예산과', '이한결', '4명', '500,000원']];

describe('문서 수합: 첫 줄이 인쇄 값인 4열 서식', () => {
  const firsts: Array<[string, string]> = [
    ['행사명·일시', '| 행사명 | 가온 한마당 | 일시 | 2026. 12. 24. |'],
    ['행사명·시각', '| 행사명 | 가온 한마당 | 시작 | 14:00 |'],
    ['문의·참가비', '| 문의 | 02-450-7114 | 참가비 | 10,000원 |'],
  ];
  it.each(firsts)('%s: 한 문서 = 한 줄로 읽는다', async (name, first) => {
    const dir = join(env.work, `printed-${name}`); mkdirSync(dir, { recursive: true });
    const paths: string[] = [];
    for (const [dept, person, n, cost] of PEOPLE) {
      const p = join(dir, `참석조사_${dept}.hwpx`);
      await hwpx(p, `# 참석 조사서\n\n${first}\n| --- | --- | --- | --- |\n| 참석 부서 | ${dept} | 참석 인원 | ${n} |\n| 인솔자 | ${person} | 소요 예산 | ${cost} |\n`);
      paths.push(p);
    }
    const r = await call('collect_gather', { paths, roster: ROSTER });
    const rows = await sheet(r.output_path);
    const head = rows[0];
    for (const bad of ['가온 한마당', '2026. 12. 24.', '14:00', '02-450-7114', '10,000원']) expect(head).not.toContain(bad);
    expect(head).toEqual(expect.arrayContaining(['참석 인원', '인솔자', '소요 예산']));
    for (const [dept, person, n, cost] of PEOPLE) {
      const row = rows.find((x) => x[1] === dept)!;
      expect([row[head.indexOf('인솔자')], row[head.indexOf('참석 인원')], row[head.indexOf('소요 예산')]]).toEqual([person, n, cost]);
    }
    expect(rows.filter((x) => ROSTER.includes(x[1]))).toHaveLength(3);
    expect(r.columns.find((c: { label: string }) => c.label === '참석 인원').total).toBe(9);
  }, 60_000);

  it('줄 이름이 인쇄된 명단 표(과정마다 인원을 적는 표)는 그대로 줄마다 읽는다', async () => {
    const dir = join(env.work, 'matrix'); mkdirSync(dir, { recursive: true });
    const paths: string[] = [];
    for (const [dept, a, b] of [['총무과', '3', '2'], ['세무과', '1', '4']]) {
      const p = join(dir, `수요_${dept}.hwpx`);
      await hwpx(p, `# 교육 수요 조사\n\n| 희망 과정 | 인원 | 교육 장소 | 비고 |\n| --- | --- | --- | --- |\n| 엑셀 기초 | ${a} | 전산교육장 | 없음 |\n| 한글 문서 | ${b} | 전산교육장 | 없음 |\n`);
      paths.push(p);
    }
    const r = await call('collect_gather', { paths, roster: ROSTER });
    const rows = await sheet(r.output_path);
    expect(rows[0]).toEqual(expect.arrayContaining(['희망 과정', '인원', '교육 장소']));
    expect(rows.filter((x) => ROSTER.includes(x[1]))).toHaveLength(4);
    expect(r.columns.find((c: { label: string }) => c.label === '인원').total).toBe(10);
  }, 60_000);

  it.each([['날짜', '2026. 12. 24.'], ['인원', '20명'], ['금액', '10,000원']])('둘째 열 이름이 %s 꼴인 줄 이름 인쇄 명단도 줄마다 읽는다', async (_n, name) => {
    const dir = join(env.work, `named-${_n}`); mkdirSync(dir, { recursive: true });
    const paths: string[] = [];
    for (const [dept, a, b] of [['총무과', '3', '2'], ['세무과', '1', '4']]) {
      const p = join(dir, `수요_${dept}.hwpx`);
      await hwpx(p, `# 교육 수요 조사\n\n| 과정 | ${name} | 장소 | 비고 |\n| --- | --- | --- | --- |\n| 엑셀 기초 | ${a} | 전산교육장 | 없음 |\n| 한글 문서 | ${b} | 전산교육장 | 없음 |\n`);
      paths.push(p);
    }
    const r = await call('collect_gather', { paths, roster: ROSTER });
    const rows = await sheet(r.output_path);
    expect(rows[0]).toEqual(expect.arrayContaining(['과정', name, '장소', '비고']));
    expect(rows.filter((x) => ROSTER.includes(x[1]))).toHaveLength(4);
  }, 60_000);

  it.each([['수', '3', '2', '1', '4'], ['빈칸', '3', '', '1', '4'], ['줄표', '3', '-', '1', '4'], ['단위 붙은 수', '3명', '2명', '1명', '4명']])('날짜 열 아래가 줄마다 수(%s)인 표는 장소가 줄마다 달라도 명단이다', async (kind, a1, b1, a2, b2) => {
    const dir = join(env.work, `dated-count-${kind}`); mkdirSync(dir, { recursive: true });
    const paths: string[] = [];
    for (const [dept, a, b] of [['총무과', a1, b1], ['세무과', a2, b2]]) {
      const p = join(dir, `수요_${dept}.hwpx`);
      await hwpx(p, `# 교육 수요 조사\n\n| 과정 | 2026. 12. 24. | 장소 | 비고 |\n| --- | --- | --- | --- |\n| 엑셀 기초 | ${a} | 전산교육장 | 없음 |\n| 한글 문서 | ${b} | 대강당 | 없음 |\n`);
      paths.push(p);
    }
    const r = await call('collect_gather', { paths, roster: ROSTER });
    const rows = await sheet(r.output_path);
    expect(rows[0]).toEqual(expect.arrayContaining(['과정', '2026. 12. 24.', '장소', '비고']));
    expect(rows.filter((x) => ROSTER.includes(x[1]))).toHaveLength(4);
  }, 60_000);

  it('날짜가 열 이름인 출석 표는 명단이다', async () => {
    const dir = join(env.work, 'attend'); mkdirSync(dir, { recursive: true });
    const paths: string[] = [];
    for (const dept of ['총무과', '세무과']) {
      const p = join(dir, `출석_${dept}.hwpx`);
      await hwpx(p, `# 교육 출석 확인\n\n| 과정 | 2026. 12. 24. | 2026. 12. 25. | 비고 |\n| --- | --- | --- | --- |\n| 엑셀 기초 | ${dept === '총무과' ? 3 : 1} | 2 | 없음 |\n| 한글 문서 | 1 | 1 | 없음 |\n`);
      paths.push(p);
    }
    const r = await call('collect_gather', { paths, roster: ROSTER });
    const rows = await sheet(r.output_path);
    expect(rows[0]).toEqual(expect.arrayContaining(['과정', '2026. 12. 24.', '2026. 12. 25.']));
    expect(rows.filter((x) => ROSTER.includes(x[1]))).toHaveLength(4);
  }, 60_000);
});

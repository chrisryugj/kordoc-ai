/** 문서 수합: 그림 칸 글은 결과 엑셀에 넣지 않는다 — 문서를 읽으면 칸에 든 그림이 "![image](image_007.wmf)" 글로 온다(명단 표의 격자는
 *  링크 풀기를 거쳐 "!image (image_007.wmf)"). 결재란의 서명 그림 칸("07/15⏎![image](image_002.bmp)")·서명 열·로고 칸이 그 글 그대로
 *  결과 엑셀에 찍혔다 (r97 9회차 k40: 8회차의 공문 두문 표 고침 뒤 실제 공문 149개를 하나씩 수합해 보았다. 그림 글이 든 결과 21개).
 *  글이 함께 든 칸은 그림 글만 빼고, 그림뿐인 칸은 "(그림)" 으로 적는다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let n = 0;
beforeAll(() => { env = setupEnv(); });

async function sheet(path: string): Promise<string[][]> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  return [...xml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map((rm) => [...rm[1].matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map((m) => /<t[^>]*>([\s\S]*?)<\/t>/.exec(m[1] ?? '')?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(m[1] ?? '')?.[1] ?? ''));
}
const DEPTS = ['총무과', '세무과'];
async function gather(make: (dept: string, i: number) => string): Promise<string[][]> {
  const dir = join(env.work, `k40c-${n++}`);
  mkdirSync(dir, { recursive: true });
  const paths: string[] = [];
  for (const [i, dept] of DEPTS.entries()) {
    const p = join(dir, `회신_${dept}.hwpx`);
    writeFileSync(p, Buffer.from(await markdownToHwpx(make(dept, i), {})));
    paths.push(p);
  }
  const r = await call('collect_gather', { paths, roster: DEPTS, output_dir: join(dir, 'out') });
  return sheet(r.output_path);
}
// 문서에 글로 적어 두면 읽은 칸 글이 그림 칸과 같은 꼴이 된다
const PIC = (k: number, ext = 'bmp') => `\\!\\[image\\]\\(image_00${k}.${ext}\\)`;

describe('문서 수합: 그림 칸 글', () => {
  it('서식 칸 값의 그림 글은 뺀다', async () => {
    const rows = await gather((dept, i) => `| 부서명 | ${dept} | 담당자 | 김${dept[0]}온 |\n| --- | --- | --- | --- |\n| 결재일 | 07/1${i + 4}<br>${PIC(2)} | 서명 | ${PIC(3)} |\n| 참석 인원 | ${i + 3} | 로고 | ${PIC(4, 'png')} |\n`);
    expect(rows.flat().join('\n')).not.toMatch(/image/);
    expect(rows[0]).toEqual(expect.arrayContaining(['담당자', '결재일', '참석 인원']));
    const data = rows.filter((x) => DEPTS.includes(x[1]));
    expect(data.map((x) => x[rows[0].indexOf('결재일')])).toEqual(['07/14', '07/15']);
  }, 60_000);

  it('명단 표의 서명 열: 그림은 "(그림)" 으로, 글로 적은 서명은 그대로', async () => {
    const rows = await gather((dept, i) => `| 연번 | 성명 | 직급 | 서명 |\n| --- | --- | --- | --- |\n| 1 | 김${dept[0]}온 | 주무관 | ${PIC(2, 'png')} |\n| 2 | 이${dept[0]}래 | 주무관 | ${i ? '이세래 (인)' : PIC(3, 'png')} |\n`);
    expect(rows.flat().join('\n')).not.toMatch(/image/);
    expect(rows[0]).toEqual(expect.arrayContaining(['성명', '직급', '서명']));
    const data = rows.filter((x) => DEPTS.includes(x[1]));
    expect(data).toHaveLength(4);
    const at = rows[0].indexOf('서명');
    expect(data.map((x) => x[at] ?? '')).toEqual(['(그림)', '(그림)', '(그림)', '이세래 (인)']);
  }, 60_000);

  it('느낌표·괄호가 든 보통 글은 그대로다', async () => {
    const rows = await gather((dept) => `| 부서명 | ${dept} | 담당자 | 김${dept[0]}온 |\n| --- | --- | --- | --- |\n| 건의 | 꼭 반영! (image 파일 첨부) | 비고 | 사진\\[1\\] 참조 |\n| 의견 | 주의\\!\\[붙임 1\\]\\(별지 서식\\) 반드시 제출 | 기타 | 적극 검토 바랍니다! |\n`);
    for (const text of ['꼭 반영! (image 파일 첨부)', '사진[1] 참조', '주의![붙임 1](별지 서식) 반드시 제출', '적극 검토 바랍니다!']) expect(rows.flat(), text).toContain(text);
  }, 60_000);

  it('그림 파일을 꺼내지 못한 그림의 글("[이미지: …]")도 같다', async () => {
    const rows = await gather((dept, i) => `| 부서명 | ${dept} | 담당자 | 김${dept[0]}온 |\n| --- | --- | --- | --- |\n| 결재일 | 07/1${i + 4} \\[이미지: image_002.bmp\\] | 서명 | \\[이미지: image_003.bmp\\] |\n`);
    expect(rows.flat().join('\n')).not.toMatch(/image/);
    const data = rows.filter((x) => DEPTS.includes(x[1]));
    expect(data.map((x) => x[rows[0].indexOf('결재일')])).toEqual(['07/14', '07/15']);
  }, 60_000);
});

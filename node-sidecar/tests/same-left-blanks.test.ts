/** 값 하나를 앞 칸에만 넣고 비워 둔 같은 이름의 빈칸(신청인·대리인의 "성명")을 알린다.
 *  kordoc 4.26.45 의 같은 이름 막이는 비워 둔 칸까지 세어 그 이름을 통째로 뺀다: 그대로 쓰면 앞 칸에 들어가던 값까지 빠진다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { runWorkTool } from '../src/core/agent-tools/index.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const person = (who: string) => `<tr><td rowspan="2">${who}</td><td colspan="3">성명</td><td colspan="2">생년월일</td></tr><tr><td colspan="5">주소<br>________(전화번호 :________)</td></tr>`;
/** 신청인과 대리인의 칸 이름이 같고, 이름 칸 안에 값을 적는 신청서 */
const TWO = `<table>${person('신청인')}${person('대리인')}<tr><td>신청사유</td><td colspan="5"></td></tr></table>`;
/** 이름 칸 옆에 적는 신청서: 두 칸 다 들어갈 수 있어 넣지 않는다(종전 그대로) */
const BESIDE = '| 신청인 | 성명 | |\n| --- | --- | --- |\n| 대리인 | 성명 | |\n| 신청사유 | 내용 | |\n';
const form = async (name: string, md: string) => {
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(`# 신청서\n\n${md}`)));
  return p;
};
const text = async (p: string) => ((await parse(readFileSync(p), { layoutTables: 'keep' })) as { markdown: string }).markdown;
const count = (s: string, x: string) => s.split(x).length - 1;

describe('같은 이름의 빈칸이 더 있으면 앞 칸에만 넣고 알린다', () => {
  it('양식 채우기: 앞 칸에 넣고 same_left 로 알린다. 칸이 한 곳인 이름은 알리지 않는다', async () => {
    const path = await form('양식.hwpx', TWO);
    const r = await call('form_fill', { input_path: path, values: { 성명: '김가온', 신청사유: '이전' }, output_path: join(env.out, '양식_채움.hwpx') });
    expect(r.rejected).toEqual([]);
    expect(r.filled.map((f: { label: string; target: unknown }) => [f.label, f.target])).toEqual([['성명', { table: 0, row: 0, col: 1 }], ['신청사유', { table: 0, row: 4, col: 1 }]]);
    expect(r.same_left).toEqual(['성명']);
    expect(r.verification.reparse_ok).toBe(true);
    expect(count(await text(r.output_path), '김가온')).toBe(1);
    expect((await call('form_fill', { input_path: path, values: { 신청사유: '이전' }, dry_run: true })).same_left).toBeUndefined();
  }, 60_000);

  it('이름 칸 옆에 적는 서식은 종전대로 넣지 않고 rejected 로만 알린다', async () => {
    const r = await call('form_fill', { input_path: await form('옆칸.hwpx', BESIDE), values: { 성명: '김가온', 내용: '이전' }, dry_run: true });
    expect([r.rejected, r.same_left]).toEqual([['성명'], undefined]);
  }, 60_000);

  it('서식함과 작업 AI 도구도 같은 이름을 알린다', async () => {
    const path = await form('서식.hwpx', TWO);
    const r = await call('template_fill', { path, values: { 성명: '김가온', 신청사유: '이전' } });
    expect([r.rejected, r.same_left]).toEqual([undefined, ['성명']]);
    expect(count(await text(r.output_path), '김가온')).toBe(1);
    const tool = await runWorkTool('fill_form', { path, values: { 성명: '김가온', 신청사유: '이전' } }, call as never);
    expect(tool.output).toMatch(/같은 이름의 빈칸이 더 있어 앞 칸에만 넣음\(.*\): 성명/);
  }, 60_000);

  it('명부로 여러 장: 미리보기와 결과가 그 열을 알리고, 문서마다 앞 칸에 들어간다', async () => {
    const tpl = await form('명부 양식.hwpx', TWO);
    const data = join(env.work, '명부.csv');
    writeFileSync(data, '성명,신청사유\n김가온,이전\n박다솜,폐업\n');
    const plan = await call('mail_merge_plan', { template_path: tpl, data_path: data, org: false });
    expect([plan.rejected, plan.same_left]).toEqual([[], ['성명']]);
    const r = await call('mail_merge', { template_path: tpl, data_path: data, org: false, output_dir: join(env.out, '명부') });
    expect([r.failed, r.rejected, r.same_left]).toEqual([[], [], ['성명']]);
    const mds = await Promise.all(r.outputs.map(text));
    expect(mds.map((md) => [count(md, '김가온'), count(md, '박다솜')])).toEqual([[1, 0], [0, 1]]);
  }, 60_000);

  it('지출조서 서식의 표 밖 칸: 앞 칸에 넣고 알리며, 옆 칸이 여러 곳이라 넣지 않은 것도 알린다', async () => {
    const rows = [{ date: '2026-11-04', vendor: '가온문구', purpose: '사무용품', amount: '12,000' }];
    const make = async (name: string, md: string) => call('receipt_report', { rows, form_path: await form(name, md), output_dir: env.out });
    const inside = await make('발의 지급.hwpx', '| 부서: | 작성자: |\n| --- | --- |\n| 기관명: | 비고: |\n\n지급\n\n| 부서: | 확인자: |\n| --- | --- |\n| 은행: | 비고: |\n');
    expect(inside.warnings).toContain('같은 이름의 빈칸이 더 있어 앞 칸에만 넣었습니다: 부서. 나머지 칸은 문서를 열어 직접 채우세요.');
    expect(count(await text(inside.output_path), '총무과')).toBe(1);
    const beside = await make('옆칸 지출.hwpx', '| 발의 | 부서 | |\n| --- | --- | --- |\n| 지급 | 부서 | |\n| 접수 | 기관명 | |\n');
    expect(beside.warnings).toContain('같은 이름 칸이 여러 곳이라 넣지 않았습니다: 부서. 그 칸은 문서를 열어 직접 채우세요.');
    expect(count(await text(beside.output_path), '총무과')).toBe(0);
  }, 60_000);
});

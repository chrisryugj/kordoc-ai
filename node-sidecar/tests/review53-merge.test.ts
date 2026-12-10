/** 53차 리뷰: 명부로 여러 장 만들기·서식 채우기(template_fill)
 *  H2 이름이 앞부분만 같은 다른 칸의 글을 덮음(52차 막이는 form_fill 에만) · N1 이름 열이 빈 줄의 순번 이름·실패 알림 · N2 날짜·시각 이름 열 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { call, corpus, hasCorpus, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const sq = (s: string) => s.replace(/\s+/g, '');
const count = (s: string, w: string) => sq(s).split(sq(w)).length - 1;
const textOf = async (p: string) => {
  const b = readFileSync(p);
  const r = await parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, { layoutTables: 'keep' });
  return r.success ? r.markdown : '';
};
const form = async (name: string, md: string) => {
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(`# 가온시 서식\n\n${md}`)));
  return p;
};
const csv = (name: string, body: string) => {
  const p = join(env.work, name);
  writeFileSync(p, body);
  return p;
};
const names = (outputs: string[]) => outputs.map((p) => basename(p));
type Plan = { columns: Array<{ name: string; fields: string[] }>; fields: Array<{ name: string; column?: string; org?: string; clears?: boolean; value?: string }>; rejected: string[] };
const field = (plan: Plan, name: string) => plan.fields.find((f) => sq(f.name) === sq(name));
const colFields = (plan: Plan, name: string) => plan.columns.find((c) => c.name === name)?.fields.map(sq);

/** "검침 시간대" 칸(글 "항목 구분")과 "검침시간" 칸이 따로 있는 서식 */
const meterForm = () => form('검침.hwpx', '| 항목 | 내용 |\n| --- | --- |\n| 검침 시간대 | 항목 구분 |\n\n| 검침시간 | 비고 |\n| --- | --- |\n| | |\n');

describe('H2 이름이 앞부분만 같은 다른 칸', () => {
  it('명부 열 "검침시간" 이 "검침 시간대" 칸의 글을 지우지 않고, 미리보기 짝도 제 칸 하나다', async () => {
    const tpl = await meterForm();
    const data = csv('검침.csv', '검침시간\n09:00\n10:30\n');
    const plan = await call<Plan>('mail_merge_plan', { template_path: tpl, data_path: data });
    expect(colFields(plan, '검침시간')).toEqual(['검침시간']);
    // 막은 칸은 양식 값이 그대로 남는 칸으로 (지우지도 기관 정보로 채우지도 않는다)
    expect(field(plan, '검침 시간대')).toMatchObject({ value: '항목 구분' });
    expect(field(plan, '검침 시간대')?.column).toBeUndefined();
    const before = await textOf(tpl);
    const r = await call('mail_merge', { template_path: tpl, data_path: data, output_dir: join(env.out, 'meter') });
    expect(r.outputs).toHaveLength(2);
    for (const [i, o] of r.outputs.entries()) {
      const md = await textOf(o);
      expect(count(md, '항목 구분')).toBe(count(before, '항목 구분'));
      expect(md).toContain(['09:00', '10:30'][i]);
    }
  }, 60_000);

  it('명부 열 "부서" 는 "부서" 칸에만 들어가고, 기관 정보 칸 "부서명" 은 미리보기대로 채운다 (미리보기와 결과가 같게)', async () => {
    // kordoc 4.25.69 까지는 "부서" 열이 앞부분만 같은 "부서명" 칸의 글을 지워 앱이 그 칸을 막았다.
    // 4.25.70 부터 kordoc 이 이름이 꼭 같은 칸이 있으면 앞부분 맞춤을 하지 않아 "부서명" 은 기관 정보 칸으로 남는다
    const tpl = await form('부서.hwpx', '| 항목 | 내용 |\n| --- | --- |\n| 부서명 | 항목 구분 |\n\n| 부서 | 비고 |\n| --- | --- |\n| | |\n');
    const data = csv('부서.csv', '부서,비고\n민원과,가\n세무과,나\n');
    const plan = await call<Plan>('mail_merge_plan', { template_path: tpl, data_path: data, org: true });
    expect(colFields(plan, '부서')).toEqual(['부서']);
    const dept = field(plan, '부서명');
    expect(dept?.column).toBeUndefined();
    expect(dept?.org).toBeTruthy();
    const r = await call('mail_merge', { template_path: tpl, data_path: data, org: true, output_dir: join(env.out, 'meter-org') });
    expect(r.outputs).toHaveLength(2);
    const mds = await Promise.all(r.outputs.map((o: string) => textOf(o)));
    for (const md of mds) expect(md).toContain(dept!.org!);
    expect(mds[0]).toContain('민원과');
    expect(mds[0]).not.toContain('세무과');
    expect(mds[1]).toContain('세무과');
    expect(mds[1]).not.toContain('민원과');
  }, 60_000);

  it('작업 도구·MCP 가 쓰는 template_fill 도 다른 칸의 글을 지우지 않는다', async () => {
    const tpl = await meterForm();
    const r = await call('template_fill', { path: tpl, values: { 검침시간: '09:00' }, output_path: join(env.out, '검침_채움.hwpx') });
    const md = await textOf(r.output_path);
    expect(count(md, '항목 구분')).toBe(count(await textOf(tpl), '항목 구분'));
    expect(md).toContain('09:00');
    expect(r.filled.map(sq)).toEqual(['검침시간']);
  }, 60_000);

  // 법정 서식 실파일: "신고서"·"신고인"·"신고" 칸이 한 서식에 있다. 명부 열 "신고" 가 신고인 칸("(전화번호 )")을 덮었다
  describe.skipIf(!hasCorpus('licbyl'))('법정 서식 (실문서, KORDOC_CORPUS)', () => {
    const licbyl = (key: string) => {
      const f = readdirSync(corpus('licbyl')).find((x) => x.startsWith(key) && x.endsWith('.hwpx'))!;
      const p = join(env.work, `${key}.hwpx`);
      copyFileSync(corpus(`licbyl/${f}`), p);
      return p;
    };
    // kordoc 4.25.70 부터 "신고" 와 이름이 같은 칸은 처리 절차 상자뿐이라 칸으로 보지 않는다: 맞는 칸이 없다고 알리고 서식은 그대로
    it('18269889: 명부 열 "신고" 는 맞는 칸이 없다고 알리고 "(전화번호 )" 를 지우지 않는다', async () => {
      const tpl = licbyl('18269889');
      const before = readFileSync(tpl);
      const data = csv('신고.csv', '신고\n2026. 12. 10.\n2026. 12. 11.\n');
      const plan = await call<Plan>('mail_merge_plan', { template_path: tpl, data_path: data });
      expect(colFields(plan, '신고')).toEqual([]);
      await expect(call('mail_merge', { template_path: tpl, data_path: data, output_dir: join(env.out, 'licbyl') })).rejects.toThrow(/맞지 않습니다/);
      expect(readFileSync(tpl).equals(before)).toBe(true);
    }, 60_000);
    it('18269889: template_fill 의 "신고" 값도 맞는 칸이 없다고 알리고 아무 칸도 덮지 않는다', async () => {
      const tpl = licbyl('18269889');
      const before = readFileSync(tpl);
      await expect(call('template_fill', { path: tpl, values: { 신고: '2026. 12. 10.' }, output_path: join(env.out, '신고_채움.hwpx') })).rejects.toThrow(/맞는 칸을 찾지 못해/);
      expect(readFileSync(tpl).equals(before)).toBe(true);
    }, 60_000);
  });
});

describe('N1 이름 열이 빈 줄 · 실패 알림', () => {
  it('이름 열을 골랐는데 그 줄이 비면 명부 줄 번호로 이름을 짓고, 실패 알림에 파일 순번과 명부 줄을 같이 싣는다', async () => {
    const tpl = await form('청구서.hwpx', '| 성명 | |\n| --- | --- |\n| 검침시간 | |\n');
    // 1행 머리, 3행 이름 빈 줄, 5행 양식에 넣을 값이 빈 줄(실패, 양식에 없는 비고 열만 있다)
    const data = csv('청구.csv', '성명,검침시간,비고\n김하나,09:00,\n,10:00,\n이두리,11:00,\n,,메모\n박세리,12:00,\n');
    const r = await call('mail_merge', { template_path: tpl, data_path: data, name_column: '성명', output_dir: join(env.out, 'n1') });
    expect(names(r.outputs)).toEqual(['김하나.hwpx', '청구서_3.hwpx', '이두리.hwpx', '박세리.hwpx']);
    expect(r.failed).toEqual([expect.objectContaining({ row: 5, seq: 4 })]);
  }, 60_000);

  it('이름 열을 안 고르면 순번(1, 2, 3) 이름 그대로, 실패 알림은 몇 번째인지와 명부 줄', async () => {
    const tpl = await form('청구서.hwpx', '| 성명 | |\n| --- | --- |\n| 검침시간 | |\n');
    const data = csv('청구2.csv', '성명,검침시간,비고\n김하나,09:00,\n,,메모\n이두리,11:00,\n');
    const r = await call('mail_merge', { template_path: tpl, data_path: data, output_dir: join(env.out, 'n1-seq') });
    expect(names(r.outputs)).toEqual(['청구서_1.hwpx', '청구서_3.hwpx']);
    expect(r.failed).toEqual([expect.objectContaining({ row: 3, seq: 2 })]);
  }, 60_000);
});

describe('N2 날짜·시각 이름 열', () => {
  it('이름 열이 날짜·시각이면 칸에 넣는 모양(2026. 10. 1. 09:30)으로 이름을 짓는다', async () => {
    const tpl = await form('교육.hwpx', '| 교육 일시 | |\n| --- | --- |\n| 성명 | |\n');
    const data = csv('교육.csv', '교육 일시,성명\n2026-10-01T09:30:00,김하나\n2026-10-02T00:00:00,이두리\n');
    const r = await call('mail_merge', { template_path: tpl, data_path: data, name_column: '교육 일시', output_dir: join(env.out, 'n2') });
    expect(names(r.outputs)).toEqual(['2026. 10. 1. 09 30.hwpx', '2026. 10. 2.hwpx']);
  }, 60_000);
});

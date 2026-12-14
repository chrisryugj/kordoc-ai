/** 65차 리뷰: 값이 든 문서를 양식으로 쓴 명부 채우기에서 같은 이름 칸이 두 곳(신청인·보호자)이면 앞 사람의 번호가 만든 문서마다 남고
 *  화면은 "지웁니다"라고 했다 · 한 칸 틀 안 문장의 번호는 알리지 않았다 · 앞 사람 이름("이가람")을 칸 이름으로 봐 성명 열이 빠지지 않게 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
const form = async (name: string, md: string) => {
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(`# 참가 신청서\n\n${md}`)));
  return p;
};
const text = async (p: string) => ((await parse(readFileSync(p), { layoutTables: 'keep' })) as { markdown: string }).markdown;
const merge = async (name: string, md: string, csv: string, org = false) => {
  const tpl = await form(`${name}.hwpx`, md);
  const data = join(env.work, `${name}.csv`);
  writeFileSync(data, csv);
  const plan = await call('mail_merge_plan', { template_path: tpl, data_path: data, org });
  const r = await call('mail_merge', { template_path: tpl, data_path: data, org, output_dir: join(env.out, name) });
  return { plan, r, mds: await Promise.all(r.outputs.map((o: string) => text(o))) as string[], field: (n: string) => plan.fields.find((f: { name: string }) => f.name === n) };
};
const two = (guardian: [string, string]) => `| 신청인 | 성명 | 이가람 | 휴대전화 | 010-1111-2222 |\n| --- | --- | --- | --- | --- |\n| 보호자 | 성명 | ${guardian[0]} | 휴대전화 | ${guardian[1]} |\n| 신청 내용 | 프로그램명 | 여름 캠프 | 비고 | |\n`;

describe('앞 사람의 개인정보가 만든 문서에 남지 않는다', () => {
  it('신청인만 적힌 양식: 명부에 없는 휴대전화는 "지웁니다" 대로 모든 문서에서 지운다', async () => {
    const { r, mds, field } = await merge('한 사람', two(['', '']), '프로그램명\n겨울 캠프\n봄 캠프\n');
    expect(field('휴대전화')).toMatchObject({ clears: true });
    expect(mds).toHaveLength(2);
    for (const md of mds) expect(md).not.toContain('010-1111-2222');
    expect(mds[1]).toContain('봄 캠프');
    // 명부에 없는 칸을 "넣지 않은 열"로 알리지 않는다
    expect(r.rejected).toEqual([]);
    // 탐색기 미리보기 글에도 남지 않는다
    const prv = await (await JSZip.loadAsync(readFileSync(r.outputs[0]))).file('Preview/PrvText.txt')?.async('nodebuffer');
    if (prv) expect(prv.toString('utf8') + prv.toString('utf16le')).not.toContain('010-1111-2222');
  }, 60_000);

  it('두 사람 다 적힌 양식: 명부 값은 앞 칸에, 둘째 사람 번호는 지우고 남는 이름은 알린다', async () => {
    const { plan, mds, field } = await merge('두 사람', two(['이한결', '010-3333-4444']), '성명,휴대전화\n박누리,010-5555-6666\n최다온,010-7777-8888\n');
    expect(field('휴대전화')).toMatchObject({ column: '휴대전화', clears: true });
    expect(field('성명')).toMatchObject({ column: '성명', value: '이한결' });
    expect(plan.label_cells).toBeUndefined();
    for (const [i, md] of mds.entries()) {
      expect(md).not.toMatch(/010-3333-4444|010-1111-2222/);
      expect(md).toContain(['박누리', '최다온'][i]);
      expect(md).toContain(['010-5555-6666', '010-7777-8888'][i]);
    }
  }, 60_000);

  it('둘째 칸 안에 이름표가 있으면 번호만 지운다', async () => {
    const { mds } = await merge('이름표', two(['이한결', '자택: 02-333-4444']), '휴대전화\n010-5555-6666\n');
    expect(mds[0]).toContain('자택:');
    expect(mds[0]).not.toContain('02-333-4444');
  }, 60_000);

  it('앞 칸 값은 개인정보가 아니고 둘째 칸만 번호면 둘째 칸만 지우고 앞 칸 값은 알린 대로 남긴다', async () => {
    const { mds, field } = await merge('앞 칸 글', '| 신청인 | 성명 | 이가람 | 휴대전화 | 총무과 교환, 구내 |\n| --- | --- | --- | --- | --- |\n| 보호자 | 성명 | 이한결 | 휴대전화 | 010-3333-4444 |\n| 신청 내용 | 프로그램명 | 여름 캠프 | 비고 | |\n', '프로그램명\n겨울 캠프\n');
    expect(field('휴대전화')).toMatchObject({ clears: true, value: '총무과 교환, 구내' });
    expect(mds[0]).toContain('총무과 교환, 구내');
    expect(mds[0]).not.toContain('010-3333-4444');
  }, 60_000);

  it('지울 수 없는 자리(한 칸 틀 안 문장·표 밖 같은 이름 줄)의 번호는 알린다', async () => {
    const a = await merge('틀', '| 성명 | | 연락처 | |\n| --- | --- | --- | --- |\n\n| 위 사람은 대리인 이한결(010-3333-4444)에게 접수를 위임합니다. |\n| --- |\n', '성명\n박누리\n');
    expect(a.mds[0]).toContain('010-3333-4444');
    expect(a.plan.body_pii).toEqual(['010-3333-4444']);
    const b = await merge('줄', '성명:\n\n연락처: 010-1111-2222\n\n보호자 확인\n\n연락처: 010-3333-4444\n', '성명\n박누리\n');
    const told = JSON.stringify(b.plan);
    for (const n of ['010-1111-2222', '010-3333-4444']) if (b.mds[0].includes(n)) expect(told).toContain(n);
  }, 60_000);

  it('양식에 이미 적힌 내 기관 연락처는 앞 사람 값이 아니다: 지우지 않고 남는 값으로 알리지도 않는다', async () => {
    const { mds, field } = await merge('내 기관', '| 성명 | | 비고 | |\n| --- | --- | --- | --- |\n| 이메일 | gaon@example.go.kr | 팩스 | 031-000-0001 |\n| 전화번호 | 031-000-0000 | 담당부서 | 총무과 |\n', '성명\n박누리\n', true);
    // 옛 코드: 미리보기는 기관 정보로 채운다고 하고 만든 문서의 이메일·팩스 칸은 비었다
    for (const v of ['gaon@example.go.kr', '031-000-0001', '031-000-0000', '총무과']) expect(mds[0]).toContain(v);
    expect(field('이메일')).toEqual({ name: '이메일', org: 'gaon@example.go.kr' });
    expect(field('팩스')).toEqual({ name: '팩스', org: '031-000-0001' });
  }, 60_000);

  it('둘째 칸에서 번호만 지우고 남은 이름은 알린다', async () => {
    const { mds, field } = await merge('번호만', '| 신청인 | 연락처 | 성명: 이가람 전화: 010-1111-2222 |\n| --- | --- | --- |\n| 보호자 | 연락처 | 성명: 이한결 전화: 010-3333-4444 |\n| 신청 내용 | 프로그램명 | |\n', '프로그램명\n겨울 캠프\n');
    expect(mds[0]).not.toMatch(/010-1111-2222|010-3333-4444/);
    for (const n of ['이가람', '이한결']) if (mds[0].includes(n)) expect(field('연락처').value).toContain(n);
  }, 60_000);

  it('빈 양식은 알림이 없다', async () => {
    const { plan } = await merge('빈 양식', '| 신청인 | 성명 | | 휴대전화 | |\n| --- | --- | --- | --- | --- |\n| 신청 내용 | 프로그램명 | | 비고 | |\n', '성명,휴대전화\n박누리,010-5555-6666\n');
    expect(plan.body_pii).toBeUndefined();
    expect(plan.fields.some((f: { clears?: boolean; name: string; value?: string }) => f.clears || (f.name !== '신청인' && f.name !== '신청 내용' && f.value))).toBe(false);
  }, 60_000);
});

/** 41차 리뷰: 서식 채우기·명부로 여러 장 만들기
 *  값이 든 양식의 앞 사람 개인정보 · 숨긴 시트·표지 시트 · 마지막 줄 쓰는 중 멈춤 · 거짓 "덮였습니다" · 긴 값의 거짓 "확인하지 못했습니다" */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { sendProgress } from '../src/infra/progress.js';
import { mailMerge } from '../src/core/template/index.js';
import { buildXlsx } from './fixtures/xlsx-build.js';
import { call, sample, setupEnv } from './doc-helpers.js';

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
const text = async (p: string) => ((await parse(readFileSync(p))) as { markdown: string }).markdown;
const FORM = '3-민원서류_정보공개 청구서.hwpx';

describe('41차: 명부로 여러 장 만들기', () => {
  it('값이 든 양식이면 명부에 없는 칸의 앞 사람 개인정보를 지우고, 본문 문장의 개인정보는 알린다', async () => {
    const csv = join(env.work, '청구인.csv');
    writeFileSync(csv, '청구인 성명,주소,전화번호\n홍길동,가온시 중앙로 1,010-1111-2222\n이영희,가온시 북로 9,010-3333-4444\n');
    const plan = await call('mail_merge_plan', { template_path: sample(FORM), data_path: csv });
    expect(plan.fields.filter((f: { clears?: boolean }) => f.clears).map((f: { name: string }) => f.name)).toEqual(expect.arrayContaining(['주민등록번호', '전자우편']));
    expect(plan.body_pii).toEqual(expect.arrayContaining(['010-2345-6789']));
    const r = await call('mail_merge', { template_path: sample(FORM), data_path: csv, name_column: '청구인 성명', output_dir: join(env.out, 'leak') });
    expect(r.outputs).toHaveLength(2);
    for (const o of r.outputs) {
      const md = await text(o);
      expect(md).not.toContain('900101-1234568');
      expect(md).not.toContain('gaon.kim@example.com');
    }
    expect(await text(r.outputs[0])).toContain('홍길동');
  }, 120_000);

  const form = async () => {
    const p = join(env.work, '확인서.hwpx');
    writeFileSync(p, Buffer.from(await markdownToHwpx('# 확인서\n\n| 항목 | 내용 |\n| --- | --- |\n| 성명 |   |\n| 연락처 |   |\n| 지급액 |   |\n', {})));
    return p;
  };
  const roster = { name: '명부', rows: [['성명', '연락처', '지급액'], ['김하나', { v: 1012345678, s: 1 }, { v: 50000, s: 3 }], ['이두리', { v: 1098765432, s: 1 }, { v: 70000, s: 3 }]] };
  const old = { name: '작년', rows: [['성명', '연락처', '지급액'], ['박옛날', { v: 1055556666, s: 1 }, { v: 999999, s: 3 }]] };

  it('숨긴 시트는 명부로 읽지 않는다 (지난해 명부로 문서를 만들었다)', async () => {
    const x = join(env.work, '숨김.xlsx');
    writeFileSync(x, await buildXlsx([{ ...old, state: 'hidden' }, roster]));
    const r = await call('mail_merge', { template_path: await form(), data_path: x, output_dir: join(env.out, 'hidden') });
    const md = await text(r.outputs[0]);
    expect(md).toContain('김하나');
    expect(md).not.toContain('박옛날');
  }, 60_000);

  it('첫 시트가 제목 한 칸짜리 표지여도 명부 시트를 찾는다', async () => {
    const x = join(env.work, '표지.xlsx');
    writeFileSync(x, await buildXlsx([{ name: '표지', rows: [['2026년 수당 지급 명부']] }, roster]));
    const r = await call('mail_merge', { template_path: await form(), data_path: x, output_dir: join(env.out, 'cover') });
    expect(r.outputs).toHaveLength(2);
    expect(await text(r.outputs[1])).toContain('이두리');
  }, 60_000);

  it('마지막 줄을 쓰는 동안 멈추면 끝난 것으로 내지 않고 만든 문서를 지운다', async () => {
    const csv = join(env.work, '세줄.csv');
    writeFileSync(csv, '제목\n첫째\n둘째\n셋째\n');
    const dir = join(env.out, 'cancel-last');
    const ac = new AbortController();
    vi.mocked(sendProgress).mockImplementation((p: { current?: number }) => { if (p.current === 3) ac.abort(); });
    try {
      await expect(mailMerge({ template: 'gian', data_path: csv, output_dir: dir }, ac.signal)).rejects.toThrow();
      expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
    } finally {
      vi.mocked(sendProgress).mockReset();
    }
  }, 60_000);
  it('명부 읽기(roster_read)는 엑셀에 보이는 글과 제목 줄 아래 머리 줄을 쓴다 (서식 채우기 명부에서 가져오기)', async () => {
    const x = join(env.work, '제목줄.xlsx');
    writeFileSync(x, await buildXlsx([{ name: '명부', rows: [['2026년 수당 지급 명부'], ['성명', '연락처', '지급액'], ['김하나', { v: 1012345678, s: 1 }, { v: 50000, s: 3 }]] }]));
    const r = await call('roster_read', { path: x });
    expect(r.header).toEqual(['성명', '연락처', '지급액']);
    expect(r.rows[0]).toEqual({ row: 3, cells: ['김하나', '010-1234-5678', '50,000'] });
  }, 60_000);
});

describe('41차: 서식 채우기 알림', () => {
  it('한 칸에 둘 다 들어가는 두 값은 "덮였다"고 알리지 않는다', async () => {
    const p = join(env.work, '신청서.hwpx');
    writeFileSync(p, Buffer.from(await markdownToHwpx('# 신청서\n\n| 구분 | 내용 |\n| --- | --- |\n| 성명 |   |\n| 주소 | (전화번호:                    ) |\n', {})));
    const r = await call('form_fill', { input_path: p, values: { 주소: '가온시 중앙로 1', 전화번호: '010-1111-2222' }, output_path: join(env.out, '신청서_채움.hwpx') });
    const md = await text(r.output_path);
    expect(md).toContain('가온시 중앙로 1');
    expect(md).toContain('010-1111-2222');
    expect(r.overwritten).toBeUndefined();
    expect(r.filled.map((f: { label: string }) => f.label)).toEqual(expect.arrayContaining(['주소', '전화번호']));
  }, 60_000);

  it('긴 값(1천 자 넘게)을 넣어도 다시 읽어 확인한다', async () => {
    const v = '가온시 생활체육 시설 사용료 감면 현황을 월별로 공개해 주시기 바랍니다. '.repeat(30);
    const r = await call('form_fill', { input_path: sample(FORM), values: { 주소: v }, dry_run: true });
    expect(r.verification.reparse_ok).toBe(true);
  }, 60_000);
});

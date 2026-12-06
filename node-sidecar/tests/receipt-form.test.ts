/** 영수증으로 공문에 붙일 서식(지급조서 등) 채우기 — 그때그때 고른 서식의 영수증 표와 표 밖 칸(지급총액·건수·기간·작성일·부서) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { markdownToHwpx, parse, validateHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(async () => {
  env = setupEnv();
  await call('update_settings', { settings: { org: { name: '가온시', dept: '총무과', person: '한누리' } } });
});

async function form(name: string, md: string): Promise<string> {
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(md)));
  return p;
}
const today = () => { const d = new Date(); return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`; };

const rows = [
  { date: '2026-11-01', vendor: '가온25 시청점', brn: '129-33-00668', purpose: '사무용품', amount: '51700', payment: '카드' },
  { date: '2026-11-02', vendor: '가온문구', brn: '317-04-00528', purpose: '복사지', amount: '45,100', payment: '카드' },
  { date: '2026-11-03', vendor: '한결인쇄', brn: '602-19-00788', purpose: '현수막 제작', amount: '36000', payment: '계좌이체' },
];

describe('고른 서식 채우기', () => {
  it('지급조서: 영수증마다 한 줄, 표 밖 칸(부서·작성일·지급총액·건수·기간)도 채우고 "<서식>_작성.hwpx" 로. 원본·등록 서식은 그대로', async () => {
    const path = await form('물품대금 지급조서.hwpx', [
      '# 물품대금 지급조서', '',
      '| 부서 |  | 작성일 |  |', '| --- | --- | --- | --- |', '| 지급총액 |  | 건수 |  |', '| 기간 |  |  |  |', '',
      '| 연번 | 지급일 | 지급처 | 내역 | 지급액 | 비고 |', '| --- | --- | --- | --- | --- | --- |', '|  |  |  |  |  |  |', '| 합계 |  |  |  |  |  |', '',
    ].join('\n'));
    const before = readFileSync(path);
    // 미리보기: 서식 표의 칸 차례대로
    const pre = await call('receipt_report', { rows, save: false, form_path: path });
    expect(pre.template).toBe('물품대금 지급조서.hwpx');
    expect(pre.tsv.split('\r\n')[0]).toBe('연번\t지급일\t지급처\t내역\t지급액\t비고');
    expect(pre.output_path).toBeUndefined();

    const r = await call('receipt_report', { rows, form_path: path, output_dir: env.out });
    expect(basename(r.output_path)).toBe('물품대금 지급조서_작성.hwpx');
    const buf = readFileSync(r.output_path);
    expect((await validateHwpx(buf)).ok).toBe(true);
    // 마크다운은 물결표를 앞에 빗금을 붙여 적는다
    const md = (await parse(buf)).markdown.replace(/\\~/g, '~');
    for (const v of ['가온25 시청점', '가온문구', '한결인쇄', '51,700', '132,800', '총무과', today(), '2026. 11. 1. ~ 2026. 11. 3.']) expect(md, v).toContain(v);
    expect(md).toMatch(/\| 건수 \| 3 \|/);
    expect(r.warnings.join(' ')).toMatch(/표 밖 칸도 채웠습니다/);
    expect(readFileSync(path).equals(before)).toBe(true);
    expect((await call('get_settings')).receipt.template_name).toBe('');
  });

  it('영수증 표가 없는 한 장짜리 지급조서: 칸(지급처·지급일·지급액·내역)만 채운다. 여러 장이면 합계·건수만 채우고 알린다', async () => {
    const path = await form('지급조서_한장.hwpx', '# 지급조서\n\n| 지급처 |  |\n| --- | --- |\n| 지급일 |  |\n| 지급액 |  |\n| 내역 |  |\n| 총액 |  |\n| 건수 |  |\n');
    const one = await call('receipt_report', { rows: [rows[1]], form_path: path, output_dir: env.out });
    const md = (await parse(readFileSync(one.output_path))).markdown;
    for (const v of ['가온문구', '2026. 11. 2.', '45,100', '복사지']) expect(md, v).toContain(v);

    const many = await call('receipt_report', { rows, form_path: path, output_dir: env.out });
    const md2 = (await parse(readFileSync(many.output_path))).markdown;
    expect(md2).toContain('132,800');
    expect(md2).not.toContain('가온문구');
    expect(many.warnings.join(' ')).toMatch(/한 줄씩 넣을 표가 없어/);
  });

  it('라벨과 빈칸이 번갈아 있는 지급조서는 영수증 표가 아니라 칸이다: 빈칸에 값을 넣는다', async () => {
    const path = await form('지급조서_가로.hwpx', '# 지급조서\n\n| 지급처 |  | 지급일 |  |\n| --- | --- | --- | --- |\n| 지급액 |  | 내역 |  |\n| 작성일 |  | 부서 |  |\n');
    const r = await call('receipt_report', { rows: [rows[1]], form_path: path, output_dir: env.out });
    const md = (await parse(readFileSync(r.output_path))).markdown;
    expect(md).toContain('| 지급처 | 가온문구 | 지급일 | 2026. 11. 2. |');
    expect(md).toContain('| 지급액 | 45,100 | 내역 | 복사지 |');
    expect(md).toContain('| 부서 | 총무과 |');
  });

  it('표 밖 칸 채우기는 영수증 표 안(합계 줄 "총액" 옆)과 결재란 직위 칸(부서장)을 건드리지 않는다. 등록한 기관 서식도', async () => {
    const path = await form('지급조서_결재.hwpx', '# 지급조서\n\n| 담당 | 부서장 |\n| --- | --- |\n|  |  |\n\n| 연번 | 지급일 | 지급처 | 내역 | 지급액 | 비고 |\n| --- | --- | --- | --- | --- | --- |\n|  |  |  |  |  |  |\n| 총액 |  |  |  |  |  |\n');
    const check = (md: string) => {
      expect(md).toContain('| 담당 | 부서장 |\n| --- | --- |\n|  |  |');
      expect(md).toMatch(/\| 총액 \|  \|  \|  \| 132,800 \|  \|/);
      expect(md).not.toContain('총무과');
    };
    const r = await call('receipt_report', { rows, form_path: path, output_dir: env.out });
    check((await parse(readFileSync(r.output_path))).markdown);
    await call('receipt_template_learn', { path, save: true });
    const reg = await call('receipt_report', { rows, output_dir: env.out });
    check((await parse(readFileSync(reg.output_path))).markdown);
    await call('receipt_template_clear', {});
  });

  it('고른 서식이 없어졌으면 알리고 기본 서식으로, 한글 문서가 아니면 거절', async () => {
    const r = await call('receipt_report', { rows, save: false, form_path: join(env.work, '지운 서식.hwpx') });
    expect(r.template).toBeUndefined();
    expect(r.warnings.join(' ')).toMatch(/찾지 못해 기본 서식으로/);
    const txt = join(env.work, '서식.txt');
    writeFileSync(txt, '지급조서');
    await expect(call('receipt_report', { rows, save: false, form_path: txt })).rejects.toThrow(/한글 문서\(HWP·HWPX\)만/);
  });
});

describe('고른 서식: 위쪽 라벨 표·사람이 고친 날짜 (25차 리뷰)', () => {
  const two = [
    { date: '2026-11-01', vendor: '가온25', brn: '', purpose: '사무용품', amount: '51,700', payment: '카드' },
    { date: '2026-11-02', vendor: '가온문구', brn: '', purpose: '복사지', amount: '45,100', payment: '카드' },
  ];

  it('라벨·빈칸이 번갈아 있는 위쪽 정보 표가 아니라 영수증 표에 넣는다 (합계 줄 포함)', async () => {
    const md = [
      '# 지급조서', '',
      '| 지급일 |  | 지급처 |  |', '| --- | --- | --- | --- |', '| 작성일 |  | 부서 |  |', '',
      '| 연번 | 일자 | 금액 | 비고 |', '| --- | --- | --- | --- |', '|  |  |  |  |', '|  |  |  |  |', '| 합계 |  |  |  |', '',
    ].join('\n');
    const p = join(env.work, '라벨표_지급조서.hwpx');
    writeFileSync(p, Buffer.from(await markdownToHwpx(md)));
    const pre = await call('receipt_report', { rows: two, save: false, form_path: p });
    expect(pre.tsv).toContain('합계');
    const r = await call('receipt_report', { rows: two, form_path: p, output_dir: env.out });
    const out = (await parse(readFileSync(r.output_path))).markdown;
    expect(out).toContain('| 1 | 2026. 11. 1. | 51,700 |');
    expect(out).toContain('| 합계 |  | 96,800 |');
    expect(out).not.toMatch(/\| 지급일 \| 1 /);
  });

  it('기간 칸은 날짜 차례로 (사람이 고친 2026-11-4 도)', async () => {
    const md = ['# 지출조서', '', '| 기간 |  |', '| --- | --- |', '', '| 연번 | 지급일 | 지급처 | 지급액 |', '| --- | --- | --- | --- |', '|  |  |  |  |', '| 합계 |  |  |  |', ''].join('\n');
    const p = join(env.work, '기간_지출조서.hwpx');
    writeFileSync(p, Buffer.from(await markdownToHwpx(md)));
    const rows3 = [
      { date: '2026-11-4', vendor: '가온문구', brn: '', purpose: '복사지', amount: '45,100', payment: '카드' },
      { date: '2026-11-10', vendor: '한결인쇄', brn: '', purpose: '현수막', amount: '36000', payment: '카드' },
      { date: '2026-11-20', vendor: '가온25', brn: '', purpose: '사무용품', amount: '51700', payment: '카드' },
    ];
    const r = await call('receipt_report', { rows: rows3, form_path: p, output_dir: env.out });
    expect((await parse(readFileSync(r.output_path))).markdown.replace(/\\~/g, '~')).toContain('2026. 11. 4. ~ 2026. 11. 20.');
  });
});

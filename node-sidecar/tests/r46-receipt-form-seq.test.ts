/** 46차: 고른 서식(receipt_report form_path)은 칸 이름 규칙(fieldOf)만으로 맞춘다(사용자가 고칠 대응표가 없다).
 *  "일련번호" 칸은 연번으로 알아보지 못해, 서식에 인쇄된 번호 1·2 아래 더한 줄이 "2" 를 그대로 복제한다 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { scratchEnv } from './review46-env.js';
import { fieldOf } from '../src/core/receipt/template.js';
import { receiptReport } from '../src/core/receipt/report.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof scratchEnv>;
let form: string;
const row = (date: string, vendor: string, amount: string) => ({ date, vendor, brn: '', purpose: '', amount, payment: '', note: '', supply: '', vat: '', approval: '', owner: '', address: '' });

beforeAll(async () => {
  env = scratchEnv('form-seq');
  const md = ['# 지급조서', '', '| 일련번호 | 지급일자 | 지급처 | 지급액 |', '| --- | --- | --- | --- |', '| 1 |  |  |  |', '| 2 |  |  |  |', '| 합계 |  |  |  |', ''].join('\n');
  form = join(env.work, '지급조서.hwpx');
  writeFileSync(form, Buffer.from(await markdownToHwpx(md)));
});

describe('고른 서식의 "일련번호" 칸', () => {
  it('R46-R8 일련번호 칸은 연번이어야 한다 (영수증 세 장 → 1·2·3)', async () => {
    expect.soft(fieldOf('일련번호')).toBe('seq');
    const r = await receiptReport({ rows: [row('2026-11-01', '가온문구', '1000'), row('2026-11-02', '한빛식당', '2000'), row('2026-11-03', '바른분식', '3000')], form_path: form, output_dir: env.out }, new AbortController().signal);
    const md = (await parse(readFileSync(r.output_path!))).markdown;
    const seq = md.split('\n').filter((l) => /가온문구|한빛식당|바른분식/.test(l)).map((l) => l.split('|')[1].trim());
    expect(seq).toEqual(['1', '2', '3']);
  });
});

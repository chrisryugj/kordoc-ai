/** 명부 여러 장 만들기 미리보기(mail_merge_plan): 양식에 적힌 값이 그대로 남는 칸을 알릴 때 kordoc 칸 글의 표지가 보였다
 *  ("양식에 적힌 값이 모든 문서에 그대로 남는 칸: 단가(US\$5), 면적(30m<sup>2</sup>)") */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

describe('명부 여러 장 만들기: 양식에 남는 값', () => {
  let form: string;
  let roster: string;
  beforeAll(async () => {
    const env = setupEnv();
    form = join(env.work, '신청서.hwpx');
    // 한글에 보이는 글: 단가 US$5 · 면적 30m2 (2 는 위첨자) · 금액($) 빈칸
    writeFileSync(form, Buffer.from(await markdownToHwpx('# 신청서\n\n| 성명 |  |\n| --- | --- |\n| 단가 | US\\$5 |\n| 면적 | 30m<sup>2</sup> |\n| 금액(\\$) |  |\n')));
    roster = join(env.work, '명부.csv');
    writeFileSync(roster, '성명\n김가온\n박하늘\n');
  });

  it('남는 값과 칸 이름에 역슬래시·첨자 태그가 없다', async () => {
    const plan = await call('mail_merge_plan', { template_path: form, data_path: roster });
    const fields = plan.fields as Array<{ name: string; value?: string; column?: string }>;
    expect(fields.find((f) => f.name === '단가')?.value).toBe('US$5');
    expect(fields.find((f) => f.name === '면적')?.value).toBe('30m2');
    expect(fields.map((f) => f.name)).toContain('금액($)');
    expect(fields.find((f) => f.name === '성명')?.column).toBe('성명');
  });

  it('서식 칸 목록(template_fields)의 값은 엔진이 채우기에 쓰는 꼴 그대로', async () => {
    const r = await call('template_fields', { path: form });
    expect((r.fields as Array<{ name: string; value?: string }>).find((f) => f.name === '면적')?.value).toBe('30m<sup>2</sup>');
  });
});

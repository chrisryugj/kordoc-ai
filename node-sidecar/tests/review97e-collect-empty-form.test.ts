/** 문서 수합: 칸을 하나도 채우지 않고 낸 한글 서식을 "제출"로 세던 것.
 *  빈 서식을 그대로 돌려보낸 부서가 제출 현황에 "제출, 빈칸 4" 로 적히고 독촉 대상에서 빠졌다 (엑셀 빈 서식은 이미 "다시 받아야 함") */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const form = async (p: string, dept: string, person: string, n: string, course: string) => writeFileSync(p, Buffer.from(await markdownToHwpx(`# 교육 수요 조사서\n\n| 항목 | 내용 |\n| --- | --- |\n| 부서명 | ${dept} |\n| 담당자 | ${person} |\n| 희망 인원 | ${n} |\n| 희망 과정 | ${course} |\n`, {})));

describe('문서 수합: 빈 한글 서식', () => {
  it('채운 칸이 없는 서식은 제출이 아니라 다시 받을 문서로 알리고 독촉에 넣는다', async () => {
    const dir = join(env.work, 'empty'); mkdirSync(dir, { recursive: true });
    const a = join(dir, '조사서_총무과.hwpx'); const b = join(dir, '조사서_세무과.hwpx'); const c = join(dir, '조사서_기획예산과.hwpx');
    await form(a, '총무과', '김가온', '3', '엑셀 기초'); await form(b, '세무과', '박하늘', '2', ''); await form(c, '', '', '', '');
    const r = await call('collect_gather', { paths: [a, b, c], roster: ['총무과', '세무과', '기획예산과'] });
    const st = (dept: string) => r.status.find((s: { dept: string }) => s.dept === dept);
    expect(st('기획예산과')).toMatchObject({ submitted: false, unreadable: true });
    expect(r.missing).toEqual(['기획예산과']);
    expect(r.reminder).toContain('기획예산과');
    expect(r.separate.map((s: { path: string; reason: string }) => [basename(s.path), s.reason])).toEqual([['조사서_기획예산과.hwpx', expect.stringContaining('빈 서식')]]);
    // 한 칸만 비운 부서는 종전대로 제출 + 빈칸 1
    expect(st('세무과')).toMatchObject({ submitted: true, blanks: 1 });
    expect(r.blanks).toBe(1);
    expect(r.submissions).toBe(2);
  });
});

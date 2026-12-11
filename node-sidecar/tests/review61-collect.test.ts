/** 61차 리뷰: 문서 수합
 *  M  사람 칸 이름이 "신청자"면 같은 부서 세 사람의 같은 서식(내려받기 번호)을 한 문서의 판으로 보아 합계 10이 7 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let n = 0;
const fresh = () => { const d = join(env.work, `c61-${n++}`); mkdirSync(d, { recursive: true }); return d; };
beforeAll(() => { env = setupEnv(); });

const form = (who: string, count: number, label = '신청자') => `# 교육 신청서\n\n| 항목 | 기재 |\n| --- | --- |\n| ${label} | ${who} |\n| 직급 | 주무관 |\n| 희망과정 | 문서 실무 |\n| 신청 인원 | ${count} |\n`;
const now = Date.now() / 1000;
/** 한글 신청서 하나 (at: 몇 초 전에 고친 것으로) */
async function doc(path: string, md: string, ago: number) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
  utimesSync(path, now - ago, now - ago);
  return path;
}
const totalOf = (r: { columns: Array<{ label: string; total?: number }> }, label: string) => r.columns.find((c) => c.label === label)?.total;

describe('61차: 사람 칸 이름이 "신청자"·"신청인"이어도 사람마다 센다', () => {
  it.each(['신청자', '신청인', '참석자'])('같은 부서 세 사람이 같은 이름(내려받기 번호)으로 낸 신청서: %s', async (label) => {
    const d = fresh();
    const a = join(d, '제출', '총무과');
    const paths = [
      await doc(join(a, '교육신청서.hwpx'), form('홍길동', 1, label), 300),
      await doc(join(a, '교육신청서 (1).hwpx'), form('김가온', 2, label), 200),
      await doc(join(a, '교육신청서 (2).hwpx'), form('박하늘', 3, label), 100),
      await doc(join(d, '제출', '기획예산과', '교육신청서.hwpx'), form('이나라', 4, label), 50),
    ];
    const r = await call('collect_gather', { paths, roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(10);
    expect(r.submissions).toBe(4);
  }, 60_000);

  it('같은 사람이 고쳐 다시 낸 판은 여전히 뒤 판만 센다', async () => {
    const d = fresh();
    const a = join(d, '제출', '총무과');
    const paths = [
      await doc(join(a, '교육신청서.hwpx'), form('홍길동', 1), 300),
      await doc(join(a, '교육신청서_수정.hwpx'), form('홍길동', 5), 100),
      await doc(join(d, '제출', '기획예산과', '교육신청서.hwpx'), form('이나라', 4), 50),
    ];
    const r = await call('collect_gather', { paths, roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(totalOf(r, '신청 인원')).toBe(9);
    expect(r.submissions).toBe(2);
  }, 60_000);
});

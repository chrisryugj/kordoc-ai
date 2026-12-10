/** 54차 리뷰: 문서 수합
 *  COLLECT-USAGE 효과 집계가 모은 제출 파일 수가 아니라 엑셀 줄 수를 셈 (400명 명단 CSV 하나 = 400문서) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let n = 0;
const fresh = () => { const d = join(env.work, `c54-${n++}`); mkdirSync(d, { recursive: true }); return d; };
const collectCount = async () => (await call('usage_report', { range: 'month' })).items.find((i: { key: string }) => i.key === 'collect').count as number;
beforeAll(() => { env = setupEnv(); });

describe('54차: 문서 수합 효과 집계', () => {
  it('400명 명단 CSV 하나와 못 읽는 파일 하나를 모으면 문서 수합은 1문서로 센다', async () => {
    const d = fresh();
    const csv = join(d, '교육대상자명단_총무과.csv');
    writeFileSync(csv, ['부서,성명,직급,희망과정', ...Array.from({ length: 400 }, (_, i) => `총무과,가온${i + 1},주무관,문서 실무`)].join('\r\n'));
    const bad = join(d, '교육대상자명단_기획예산과.hwpx');
    writeFileSync(bad, 'not a zip');
    const before = await collectCount();
    const r = await call('collect_gather', { paths: [csv, bad], roster: ['총무과', '기획예산과'], output_dir: join(d, 'out') });
    expect(r.rows).toBe(401);
    expect(r.submissions).toBe(1);
    expect(await collectCount() - before).toBe(1);
  }, 60_000);

  it('같은 부서가 고쳐 다시 낸 앞 판은 모은 제출 파일 수에서 뺀다', async () => {
    const d = fresh();
    const old = join(d, '수요조사_총무과.csv');
    writeFileSync(old, '부서,희망인원\r\n총무과,3\r\n');
    const fixed = join(d, '수요조사_총무과_최종.csv');
    writeFileSync(fixed, '부서,희망인원\r\n총무과,5\r\n');
    const r = await call('collect_gather', { paths: [old, fixed], roster: ['총무과'], output_dir: join(d, 'out') });
    expect(r.submissions).toBe(1);
  }, 60_000);
});

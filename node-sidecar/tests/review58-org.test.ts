/** 58차 리뷰: 우리 기관 문서 모음
 *  L4 같은 문서의 HWP·HWPX 를 따로 동시에 넣으면 넣기마다 시작할 때 읽은 목록과만 견줘 둘 다 들어갔다 → 목록에 합칠 때 줄 지문으로도 견준다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { orgCorpusAdd, orgCorpusList } from '../src/core/org-corpus/index.js';
import { rhwpConvert } from '../src/core/render/rhwp.js';

const report = (title: string) => `# ${title}

## 추진 배경

□ 시민 불편 해소 필요
  ㅇ 관련 민원 해마다 늘어남
    - 2025년 민원 120건

## 추진 계획

□ 추진 일정: 2026. 11.
  ㅇ 처리 기간 단축

※ 소요 예산은 기정 예산으로 집행함
`;

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe('L4 같은 문서의 HWP·HWPX 동시 넣기', () => {
  it('따로 동시에 넣어도 하나만 들어가고 다른 하나는 이미 넣은 문서로 알린다', async () => {
    const hwpx = new Uint8Array(await markdownToHwpx(report('민원 처리 개선 보고'), { gongmun: { preset: 'report' } }));
    const a = join(env.work, '보고.hwpx');
    const b = join(env.work, '보고.hwp');
    writeFileSync(a, hwpx);
    writeFileSync(b, await rhwpConvert(hwpx, 'hwp'));
    const [ra, rb] = await Promise.all([orgCorpusAdd([a]), orgCorpusAdd([b])]);
    expect(ra.added + rb.added).toBe(1);
    expect([...ra.skipped, ...rb.skipped].map((s) => s.reason)).toEqual([expect.stringMatching(/이미 넣은 문서입니다/)]);
    expect((await orgCorpusList()).docs.length).toBe(1);
  }, 120_000);
});

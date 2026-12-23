/** 괄호 뒤 상세주소(r97)의 건수 — 한글 문서 가리기가 주소 하나("… (자양동, 광진아파트) 101동 1004호")를 엔진이 가린 앞부분과
 *  사본 손질이 마저 가린 동·호로 따로 세어 결과에 "주소 2곳" 으로 알렸다 (r97 2회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { missedAddressHits } from '../src/core/redact/rules.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const BASE = '서울특별시 광진구 자양로 117 (자양동, 광진아파트)';

describe('괄호 뒤 상세주소의 건수 (한글 문서 가리기)', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  it('이어진 상세주소는 앞 주소에 딸린 것으로 표시한다', () => {
    const copy = '주소: 서울특별시 광진구 ●●● ●●● (●●●, ●●●●●) 101동 1004호 / 가온시 한빛로 123, 101동 1004호';
    expect(missedAddressHits(copy).map((h) => [copy.slice(h.index, h.index + h.length), h.tail ?? false])).toEqual([['101동 1004호', true], ['한빛로 123, 101동 1004호', false]]);
  });

  it('한 주소는 한 곳으로 센다 (미리 찾아보기도)', async () => {
    const src = join(env.work, '주소 건수.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx(`# 방문 안내\n\n신청인 주소: ${BASE} 101동 1004호\n\n대리인 주소: 가온시 한빛로 123, 202동 303호\n`)));
    const dry = await call('redact', { path: src, rules: ['address'], dry_run: true });
    expect(dry.total).toBe(2);
    const r = await call('redact', { path: src, rules: ['address'] });
    expect(r.total).toBe(2);
    expect(r.hits).toEqual([expect.objectContaining({ rule: 'address', count: 2 })]);
    expect(r.residual).toBe(0);
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    for (const secret of ['자양로', '1004호', '101동', '한빛로', '303호']) expect(back.markdown, secret).not.toContain(secret);
  }, 60_000);
});

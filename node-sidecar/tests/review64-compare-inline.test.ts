/** 64차: 비교가 6KB 문서도 매번 새 작업자를 띄워 p50 300ms 였다(글 보기 15ms) → 작은 문서 둘은 작업자 없이 */

import { describe, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
const jobs: string[] = [];
vi.mock('../src/infra/worker.js', async (orig) => {
  const m = await orig<typeof import('../src/infra/worker.js')>();
  return { ...m, runJob: (kind: string, ...rest: unknown[]) => { jobs.push(kind); return (m.runJob as (...a: unknown[]) => unknown)(kind, ...rest); } };
});
const { diffFiles } = await import('../src/core/comparator/index.js');

describe('작은 문서 비교', () => {
  it('작은 HWPX 둘은 작업자 없이 비교한다', async () => {
    jobs.length = 0;
    const d = await diffFiles(sample('2-결재전점검_연습.hwpx'), sample('4-보고서_디지털 행정 혁신 추진계획.hwpx'));
    expect(d.diffs.length).toBeGreaterThan(0);
    expect(jobs).not.toContain('compare');
  });

  it('PDF 가 끼면(바이트가 작아도 쪽이 많을 수 있다) 작업자로', async () => {
    jobs.length = 0;
    await diffFiles(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx'), sample('1-받은공문_도민체육대회 참가 협조 요청.pdf')).catch(() => undefined);
    expect(jobs).toContain('compare');
  });

  it('256KB 넘는 문서는 작업자로', async () => {
    const env = setupEnv();
    const big = join(env.work, 'big.hwpx');
    // 읽기 실패여도 작업자에서 읽다 실패한다 (작업자로 갔는지만 본다)
    writeFileSync(big, Buffer.alloc(300 * 1024, 0x20));
    jobs.length = 0;
    await diffFiles(big, big).catch(() => undefined);
    expect(jobs).toContain('compare');
  });
});

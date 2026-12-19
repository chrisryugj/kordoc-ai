/** 66차: 효과 집계 잠금 파일을 만들 수 없으면(권한·디스크 참·읽기 전용) "다른 엔진이 저장 중"으로 보고 0.2초마다 끝없이
 *  다시 했다(60초에 301번, 경고 0줄). 저장 실패처럼 간격을 늘려(2초 → 1분) 다시 하고 경고를 한 번 남긴다 */
import { afterAll, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync as realWrite } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const hits = vi.hoisted(() => ({ lock: 0, deny: true }));
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>();
  const writeFileSync = ((...a: Parameters<typeof real.writeFileSync>) => {
    if (String(a[0]).endsWith('usage.json.lock')) {
      hits.lock++;
      if (hits.deny) throw Object.assign(new Error(`EACCES: permission denied, open '${String(a[0])}'`), { code: 'EACCES' });
    }
    return real.writeFileSync(...a);
  }) as typeof real.writeFileSync;
  return { ...real, writeFileSync, default: { ...real, writeFileSync } };
});
const warns = vi.hoisted(() => [] as string[]);
vi.mock('../src/infra/logger.js', async (orig) => {
  const real = await orig<typeof import('../src/infra/logger.js')>();
  return { ...real, logger: { ...real.logger, warn: (m: string) => { warns.push(m); } } };
});

const data = join(mkdtempSync(join(tmpdir(), 'kordoc-r66-usagelock-')), 'data');
process.env.KORDOC_AI_DATA_DIR = data;
delete process.env.KORDOC_AI_POLICY;
mkdirSync(data, { recursive: true });
realWrite(join(data, 'usage.json'), JSON.stringify({ version: 1, since: new Date().toISOString(), months: {} }));

const { recordUsage, flushUsage } = await import('../src/infra/usage.js');
afterAll(() => { hits.deny = false; flushUsage(); });

it('잠금 파일을 만들 수 없으면 간격을 늘려 다시 하고 경고는 한 번', async () => {
  vi.useFakeTimers();
  try {
    recordUsage('convert', {}, {});
    await vi.advanceTimersByTimeAsync(2_000 + 60_000);
  } finally {
    vi.useRealTimers();
  }
  // 2초 뒤 첫 저장, 그 뒤 4·8·16·32초 간격: 1분 남짓에 대여섯 번(잠금 하나에 만들기 두 번까지)
  expect(hits.lock).toBeLessThan(20);
  expect(warns.filter((w) => w.includes('[usage]'))).toHaveLength(1);
});

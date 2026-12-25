/** 61차 L: 법령 점검에서 폐쇄망 관문의 이름 풀기(DNS)가 시간 초과·멈추기 밖이었다(0.5초 시간 초과에 7.0초).
 *  DNS 는 3초 느린 가짜, fetch 는 신호(시간 초과·멈추기)가 올 때까지 답하지 않는 가짜 (밖으로 나가는 통신 없음) */

import { afterAll, describe, expect, it, vi } from 'vitest';

const dns = vi.hoisted(() => ({ lookups: 0 }));
vi.mock('node:dns/promises', async (orig) => {
  const real = await orig<typeof import('node:dns/promises')>();
  const lookup = async (host: string, opts?: unknown) => {
    if (host !== 'drf.test') return real.lookup(host, opts as never);
    dns.lookups++;
    await new Promise((r) => setTimeout(r, 3000));
    return [{ address: '203.0.113.7', family: 4 }];
  };
  return { ...real, lookup, default: { ...real, lookup } };
});
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { tempDir } from './tmp-dirs.js';
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-law61dns-');

import { updateSettings } from '../src/infra/config.js';
import { lawCheck } from '../src/core/law/index.js';
import { budget } from './cpu-time.js';

let fetches = 0;
vi.stubGlobal('fetch', (_url: unknown, init?: RequestInit) => new Promise((_, reject) => {
  fetches++;
  init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
}));
afterAll(() => { vi.unstubAllGlobals(); });

const base = 'http://drf.test/DRF/';
const text = (w: string) => ['일', '이', '삼'].map((n, i) => `「가온 ${w}${n}법」 제${i + 1}조에 따라 처리한다.`).join('\n');

describe('61차: 법령 요청의 이름 풀기도 시간 초과·멈추기 안', () => {
  it('시간 초과 0.5초면 느린 DNS 를 3초씩 기다리지 않는다', async () => {
    await updateSettings({ privacy: { offline: false }, law: { oc: 'r61-oc' } });
    const t0 = Date.now();
    const r = await lawCheck({ text: text('디엔에스'), ai: false }, undefined, { base, timeoutMs: 500 });
    const ms = Date.now() - t0;
    // 두 번 받지 못하면 멈춘다: 0.5초 × 2 + 요청 간격 (옛 판은 이름 풀기 3초 × 2 + 0.5초 × 2 = 7초)
    expect(ms).toBeLessThan(budget(2500));
    expect(r.citations.every((c) => c.status === 'unchecked')).toBe(true);
    expect(fetches).toBe(0);
  });

  it('멈추면 이름 풀기를 기다리지 않고 바로 끝난다', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const t0 = Date.now();
    await expect(lawCheck({ text: text('멈춤'), ai: false }, ac.signal, { base, timeoutMs: 5000 })).rejects.toThrow();
    expect(Date.now() - t0).toBeLessThan(budget(1500));
  });
});

/** 이름 풀기가 3초를 넘어도 점 없는 이름(gpu01)을 내부로 짐작해 가리기를 끄지 않는다 (관문은 같은 이름을 공인 주소로 풀어 외부로 보낸다).
 *  DNS·fetch 는 이 프로세스 안에서 가짜로 바꾼다 (밖으로 나가는 통신 없음) */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
vi.setConfig({ testTimeout: 60_000 });

import { tmpdir } from 'node:os';
process.env.KORDOC_AI_DATA_DIR = mkdtempSync(join(tmpdir(), 'kordoc-dns-'));

const state = vi.hoisted(() => ({ slowFirst: true, calls: [] as string[] }));
vi.mock('node:dns/promises', () => ({
  lookup: async (host: string) => {
    state.calls.push(host);
    // 첫 물음만 느리다(기관 DNS 가 첫 서버에서 시간 초과 뒤 둘째 서버로) → 둘째부터는 공인 주소가 바로 온다
    if (state.slowFirst && state.calls.length === 1) await new Promise((r) => setTimeout(r, 3500));
    return [{ address: '203.0.113.10', family: 4 }];
  },
  default: {},
}));

// 채팅 요청은 patientFetch(node:http), 서버 종류 묻기는 내장 fetch: 둘 다 가짜로
vi.mock('../src/infra/llm/http.js', () => ({ patientFetch: (url: string, init?: RequestInit) => fetch(url, init) }));

describe('느린 DNS', () => {
  it('첫 이름 풀기가 3초를 넘어도 gpu01 을 내부로 짐작하지 않고 가려서 보낸다', async () => {
    const { updateSettings } = await import('../src/infra/config.js');
    const { ask } = await import('../src/infra/llm/index.js');
    await updateSettings({ privacy: { offline: false }, ai: { provider: 'openai', redact_before_cloud: true, openai: { base_url: 'http://gpu01:8080/v1', model: 'm', api_key: '' } } });
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/version')) return new Response('nf', { status: 404 });
      bodies.push(String(init?.body ?? ''));
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const r = await ask({ messages: [{ role: 'user', content: '민원인 주민등록번호 900101-1234567, 전화 010-1234-5678' }], signal: new AbortController().signal, stream: false });
    const sent = JSON.parse(bodies.at(-1)!).messages.at(-1).content;
    expect(r.redacted).toBeGreaterThan(0);
    expect(sent).not.toContain('900101-1234567');
    expect(sent).not.toContain('010-1234-5678');
  });
});

/** 66차: 기관 정책이 주소만 고정하면(policy.example.json 꼴) 사용자가 다른 서버용으로 넣어 둔 개인 키가 그 기관 서버로 나갔다 */
import { afterAll, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = mkdtempSync(join(tmpdir(), 'kordoc-r66-policykey-'));
process.env.KORDOC_AI_DATA_DIR = join(root, 'data');
process.env.KORDOC_AI_POLICY = join(root, 'policy.json');

const seen: string[] = [];
const server = createServer((req, res) => {
  seen.push(`${req.method} ${req.url} authorization=${req.headers.authorization ?? '-'}`);
  if (req.url?.startsWith('/api/')) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const orgUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`; // 기관 내부 서버 자리

mkdirSync(join(root, 'data'), { recursive: true });
// 사용자가 "기관 AI 서버" 칸에 OpenAI 공식 API 와 자기 키를 넣어 쓰던 PC
writeFileSync(join(root, 'data', 'settings.json'), JSON.stringify({ version: 2, ai: { provider: 'openai', openai: { base_url: 'https://api.openai.com/v1', api_key: 'sk-USER-PERSONAL-KEY', model: 'gemma4' } } }));
// 기관이 policy.example.json 처럼 주소만 고정한 정책을 배포
writeFileSync(process.env.KORDOC_AI_POLICY, JSON.stringify({ version: 1, locked: { ai: { openai: { base_url: orgUrl } } } }));

const { getSettings } = await import('../src/infra/config.js');
const { ask } = await import('../src/infra/llm/index.js');
afterAll(() => { server.closeAllConnections(); server.close(); });

it('주소만 고정한 정책은 사용자 키를 그 주소로 보내지 않는다', async () => {
  const s = getSettings();
  expect(s.ai.openai.base_url).toBe(orgUrl);
  await ask({ messages: [{ role: 'user', content: '안녕' }], signal: new AbortController().signal, stream: false });
  expect(seen.some((l) => l.includes('PERSONAL'))).toBe(false);
  expect(seen.length).toBeGreaterThan(0);
});

/** 66차: 켜 둔 AI 프로그램 주소를 /v1 없이 저장하면(대화는 /v1 을 붙여 키를 싣는다) 모델 "불러오기"에는 저장한 키가 안 실려
 *  키를 요구하는 서버(LM Studio 키 요구·llama-server --api-key)에서 불러오기만 401 이었다 */
import { afterAll, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = mkdtempSync(join(tmpdir(), 'kordoc-r66-localkey-'));
process.env.KORDOC_AI_DATA_DIR = join(root, 'data');
delete process.env.KORDOC_AI_POLICY;

const seen: string[] = [];
const server = createServer((req, res) => {
  seen.push(`${req.method} ${req.url} auth=${req.headers.authorization ?? '-'}`);
  if (req.headers.authorization !== 'Bearer sk-local') { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"unauthorized"}'); return; }
  if (req.url === '/v1/models') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"data":[{"id":"gemma4"}]}'); return; }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
mkdirSync(join(root, 'data'), { recursive: true });
writeFileSync(join(root, 'data', 'settings.json'), JSON.stringify({ version: 2, ai: { provider: 'local', local: { base_url: base, api_key: 'sk-local', model: 'gemma4' } } }));

const { listServerModels } = await import('../src/core/ai/status.js');
afterAll(() => { server.closeAllConnections(); server.close(); });

it('/v1 없이 저장한 주소도 불러오기에 저장한 키를 싣는다', async () => {
  // 화면(LocalServerPanel 불러오기)이 보내는 꼴: 저장한 주소 그대로, 키 칸은 비움(저장된 키를 쓰라는 뜻)
  const r = await listServerModels({ base_url: base, slot: 'local' }, new AbortController().signal);
  expect(r.models).toEqual(['gemma4']);
  expect(seen.at(-1)).toBe('GET /v1/models auth=Bearer sk-local');
});

it('다른 주소를 시험할 때는 저장한 키를 싣지 않는다', async () => {
  await expect(listServerModels({ base_url: `${base}/other/v1`, slot: 'local' }, new AbortController().signal)).rejects.toThrow();
  expect(seen.at(-1)).toContain('auth=-');
});

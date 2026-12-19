/** 66차: "이 PC에서 · 켜 둔 AI 프로그램" 에 Ollama 클라우드 모델(…-cloud)을 고르면 엔진은 외부 AI 로 보는데(가림·폐쇄망 차단)
 *  통신 기록·보안 화면의 "허용한 외부 요청" 은 127.0.0.1 만 보고 0건으로 두었다 */
import { afterAll, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'kordoc-r66-ollama-'));
process.env.KORDOC_AI_DATA_DIR = join(root, 'data');
delete process.env.KORDOC_AI_POLICY;

const { startFakeOpenAi } = await import('./ai-fake-server.js');
const fake = await startFakeOpenAi({ reply: () => '요약입니다' });
mkdirSync(join(root, 'data'), { recursive: true });
writeFileSync(join(root, 'data', 'settings.json'), JSON.stringify({ version: 2, ai: { provider: 'local', local: { base_url: `${fake.url}/v1`, api_key: '', model: 'gpt-oss:120b-cloud' } } }));

const { updateSettings } = await import('../src/infra/config.js');
const { ask, getProvider } = await import('../src/infra/llm/index.js');
const { netLogSnapshot } = await import('../src/infra/net-guard.js');

afterAll(() => fake.close());

it('클라우드 모델 요청은 외부 요청으로 기록한다', async () => {
  const p = getProvider();
  const r = await ask({ messages: [{ role: 'user', content: '담당 홍길동 010-1234-5678 에게 연락' }], signal: new AbortController().signal, stream: false });
  const net = netLogSnapshot();
  expect(p.isCloud).toBe(true);
  expect(r.redacted).toBeGreaterThan(0);
  expect(net.external_sent).toBeGreaterThan(0);
  expect(net.entries.some((e) => e.host.startsWith('ollama.com') && e.external)).toBe(true);
  await updateSettings({ privacy: { offline: true } });
  expect(() => getProvider()).toThrow();
});

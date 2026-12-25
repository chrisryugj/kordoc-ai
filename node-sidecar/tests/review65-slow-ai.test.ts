/** 65차 리뷰: 느린 AI 서버를 720초까지 기다린다는 처리가 내장 fetch 의 300초 상한에 끊겼다 / Claude API 가 답 도중에 멈추면 시간 상한이 걸리지 않았다.
 *  실제 300초는 기다리지 않는다: 내장 fetch 를 "응답 머리 대기 상한에 걸린 fetch" 로 바꿔 두고, 답을 기다리는 요청이 그 길로 가지 않는지 본다.
 *  회사 서버(api.anthropic.com·Gemini)는 이 PC 의 가짜 서버로 돌린다 (밖으로 나가는 통신 없음) */
import { createServer, type RequestListener, type Server } from 'node:http';
import { writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from './tmp-dirs.js';
import { budget } from './cpu-time.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r65-slow-');

const local = vi.hoisted(() => ({ base: '', sent: [] as string[] }));
vi.mock('../src/infra/llm/http.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/infra/llm/http.js')>();
  return { ...real, patientFetch: (u: string, ...rest: [RequestInit?, (() => void)?]) => {
    local.sent.push(u);
    return real.patientFetch(u.replace(/^https:\/\/(api\.anthropic\.com|generativelanguage\.googleapis\.com)/, local.base), ...rest);
  } };
});

// 관문의 이름 풀기도 가짜로 (공인 주소로 풀린 것처럼)
vi.mock('node:dns/promises', () => ({ lookup: async () => [{ address: '203.0.113.10', family: 4 }], default: {} }));

const { patientFetch } = await vi.importActual<typeof import('../src/infra/llm/http.js')>('../src/infra/llm/http.js');
const { createOpenAiProvider } = await import('../src/infra/llm/openai.js');
const { createGeminiProvider } = await import('../src/infra/llm/gemini.js');
const { createAnthropicProvider } = await import('../src/infra/llm/anthropic.js');
const { updateSettings } = await import('../src/infra/config.js');
const { netLogSnapshot } = await import('../src/infra/net-guard.js');

const servers: Server[] = [];
async function serve(handler: RequestListener): Promise<string> {
  const s = createServer((req, res) => { req.resume(); req.on('end', () => handler(req, res)); });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const ask = (over: Record<string, unknown> = {}) => ({ messages: [{ role: 'user' as const, content: '긴 글' }], signal: new AbortController().signal, ...over });
const SSE = { 'content-type': 'text/event-stream' };

beforeEach(async () => {
  local.sent.length = 0;
  await updateSettings({ privacy: { offline: false } });
  vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }) }); });
});
afterEach(() => { vi.unstubAllGlobals(); for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

describe('답을 기다리는 요청은 내장 fetch 의 300초 상한에 걸리지 않는다', () => {
  it('OpenAI 호환 서버', async () => {
    const url = await serve((_q, res) => { res.writeHead(200, SSE); res.end('data: {"choices":[{"delta":{"content":"답"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); });
    expect(await createOpenAiProvider({ base_url: `${url}/v1`, api_key: '', model: 'm', vision_model: '' }, 5000).chat(ask())).toBe('답');
    expect(netLogSnapshot().entries[0]).toMatchObject({ host: '127.0.0.1', external: false, allowed: true });
  });

  it('Gemini. 폐쇄망 모드면 관문이 보내기 전에 막는다', async () => {
    local.base = await serve((_q, res) => { res.writeHead(200, SSE); res.end('data: {"candidates":[{"content":{"parts":[{"text":"답"}]},"finishReason":"STOP"}]}\n\n'); });
    const p = createGeminiProvider({ api_key: 'fake', model: '' }, 5000);
    await updateSettings({ privacy: { offline: true } });
    await expect(p.chat(ask())).rejects.toThrow(/폐쇄망 모드/);
    expect(local.sent).toEqual([]);
    await updateSettings({ privacy: { offline: false } });
    expect(await p.chat(ask())).toBe('답');
    expect(local.sent).toHaveLength(1);
  });
});

describe('Claude API 가 답 도중에 멈추면', () => {
  const ev = (o: { type: string } & Record<string, unknown>) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
  const head = ev({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
    + ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    + ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '첫 문단' } });
  const tail = ev({ type: 'content_block_stop', index: 0 }) + ev({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } }) + ev({ type: 'message_stop' });
  const claude = () => createAnthropicProvider({ api_key: 'fake', model: 'claude-opus-5-5' }, 400);

  it('시간 상한(0.4초)에서 끊고 할 일을 알린다', async () => {
    local.base = await serve((_q, res) => { res.writeHead(200, SSE); res.write(head); });
    const t0 = Date.now();
    await expect(claude().chat(ask({ signal: AbortSignal.timeout(5000) }))).rejects.toThrow(/Claude가 0초 동안 응답하지 않습니다\. 잠시 뒤 다시/);
    expect(Date.now() - t0).toBeLessThan(budget(3000));
  });

  it('생각하는 동안 ping 만 와도 살아 있는 답은 끊지 않는다', async () => {
    local.base = await serve((_q, res) => {
      res.writeHead(200, SSE);
      res.write(head);
      let n = 0;
      const t = setInterval(() => { if (++n < 8) res.write(ev({ type: 'ping' })); else { clearInterval(t); res.end(tail); } }, 120);
    });
    expect(await claude().chat(ask())).toBe('첫 문단');
  });

  it('붐빔 거절(529) 뒤 다시 보낸 요청은 시간 상한을 처음부터 잰다', async () => {
    // 거절 → 0.6초 쉼 → 0.6초 뒤 답: 거절이 온 때부터 재면 상한 1초를 넘어 올 답을 끊었다
    let n = 0;
    local.base = await serve((_q, res) => {
      if (n++ === 0) { res.writeHead(529, { 'retry-after-ms': '600' }); res.end('{}'); return; }
      setTimeout(() => { res.writeHead(200, SSE); res.end(head + tail); }, 600);
    });
    expect(await createAnthropicProvider({ api_key: 'fake', model: 'claude-opus-5-5' }, 1000).chat(ask())).toBe('첫 문단');
    expect(n).toBe(2);
  });

  it('사용자가 멈추면 시간 초과가 아니라 멈춤이다', async () => {
    local.base = await serve((_q, res) => { res.writeHead(200, SSE); res.write(head); });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    await expect(claude().chat(ask({ signal: ac.signal }))).rejects.not.toThrow(/응답하지 않습니다/);
  });
});

describe('문서마다 부르는 일의 연결 실패', () => {
  it('항목 뽑기에서 한 문서만 끊기면 그 줄에 영어 원문 대신 할 일을 적는다', async () => {
    const dir = tempDir('kordoc-ai-r65-slow-docs-');
    for (const n of ['가.md', '나.md']) writeFileSync(join(dir, n), `# ${n}\n\n장소: 대강당`);
    const s = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if (!req.url!.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return; }
        if (body.includes('가.md')) { res.destroy(); return; }
        res.writeHead(200, SSE);
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"장소":"대강당"}' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    await updateSettings({ ai: { provider: 'openai', openai: { base_url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1`, model: 'm' } } });
    const { extractTable } = await import('../src/core/ai/extract.js');
    const r = await extractTable({ paths: [join(dir, '가.md'), join(dir, '나.md'), join(dir, '없음.md')], columns: ['장소'], output_path: join(dir, '뽑기.csv') }, new AbortController().signal);
    expect(r.rows).toHaveLength(1);
    expect(r.failed[0].error).toMatch(/AI 서버에 연결하지 못했습니다.*설정 › AI 연결/);
    expect(r.failed[1].error).toMatch(/파일을 찾을 수 없습니다/);
  });
});

describe('patientFetch: 내장 fetch 와 같은 약속', () => {
  it('넘겨주기는 따라가지 않는다 (그대로 돌려주거나 error 면 실패)', async () => {
    let hops = 0;
    const to = await serve((_q, res) => { hops++; res.end('넘겨받음'); });
    const from = await serve((_q, res) => { res.writeHead(307, { location: to }); res.end(); });
    const r = await patientFetch(from, { method: 'POST', body: '문서', redirect: 'manual' });
    expect([r.status, r.headers.get('location')]).toEqual([307, to]);
    expect((await patientFetch(from, { method: 'POST', body: '문서' })).status).toBe(307);
    await expect(patientFetch(from, { method: 'POST', body: '문서', redirect: 'error' })).rejects.toThrow('fetch failed');
    expect(hops).toBe(0);
  });

  it('멈추면 신호의 까닭으로, 연결 실패·도중 끊김은 fetch failed 로 끝난다', async () => {
    const hang = await serve(() => undefined);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await expect(patientFetch(hang, { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError', constructor: DOMException });
    await expect(patientFetch(hang, { signal: AbortSignal.abort(new Error('까닭')) })).rejects.toThrow('까닭');

    const half = await serve((_q, res) => { res.writeHead(200, SSE); res.write('앞'); setTimeout(() => res.destroy(), 50); });
    await expect((await patientFetch(half)).text()).rejects.toThrow('fetch failed');
    const stall = await serve((_q, res) => { res.writeHead(200, SSE); res.write('앞'); });
    const ac2 = new AbortController();
    const body = (await patientFetch(stall, { signal: ac2.signal })).text();
    setTimeout(() => ac2.abort(), 50);
    await expect(body).rejects.toMatchObject({ name: 'AbortError', constructor: DOMException });

    const gone = await serve(() => undefined);
    const s = servers.pop()!;
    await new Promise((r) => s.close(r));
    await expect(patientFetch(gone)).rejects.toMatchObject({ message: 'fetch failed', cause: { code: 'ECONNREFUSED' } });
  });

  it('읽지 않은 답을 버리면 연결을 끊는다 (붐빔 거절 뒤 다시 보낼 때마다 연결이 남았다)', async () => {
    const url = await serve((_q, res) => { res.writeHead(503); res.write('붐빔'); }); // 본문을 끝내지 않는 서버
    const open = () => new Promise<number>((r) => servers.at(-1)!.getConnections((_e, n) => r(n)));
    const r = await patientFetch(url, { method: 'POST', body: '문서' });
    expect(await open()).toBe(1);
    await r.body!.cancel();
    await vi.waitFor(async () => expect(await open()).toBe(0), { timeout: 2000 });
  });

  it('머리·본문·상태를 그대로 주고받는다', async () => {
    const url = await serve((q, res) => { res.writeHead(q.url === '/none' ? 204 : 422, { 'x-a': '1' }); res.end(q.url === '/none' ? undefined : `${q.method} ${q.headers['content-length']} ${q.headers['x-key']}`); });
    const r = await patientFetch(url, { method: 'POST', headers: new Headers({ 'x-key': 'k' }), body: '가나' });
    expect([r.status, r.ok, r.headers.get('x-a'), await r.text()]).toEqual([422, false, '1', 'POST 6 k']);
    expect((await patientFetch(`${url}/none`)).status).toBe(204);
  });
});

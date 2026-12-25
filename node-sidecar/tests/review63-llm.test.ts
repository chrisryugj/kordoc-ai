/** 63차 리뷰: AI 공급자 응답 받기 (사고 글 거름망·답 상한) */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startFakeOpenAi, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { updateSettings } from '../src/infra/config.js';
import { ANSWER_TOO_LONG, ask } from '../src/infra/llm/index.js';
import { createThinkFilter } from '../src/infra/llm/types.js';
import { agentStep } from '../src/core/ai/agent-step.js';
import { tempDir } from './tmp-dirs.js';
import { budget } from './cpu-time.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r63-llm-');
const signal = () => new AbortController().signal;
let fake: FakeServer;
let reply = '';

beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: () => reply });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' }, timeout_ms: 5000 }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

describe('M4: 사고 글 거름망', () => {
  it('새 조각만 본다: 닫지 않은 <think> 뒤 3자씩 10만 조각도 1초 안, 숨긴 글자 수를 센다', () => {
    const f = createThinkFilter();
    const t = performance.now();
    let out = f.push('앞 글 <think>');
    for (let i = 0; i < 100_000; i++) out += f.push('생각중');
    out += f.flush();
    expect(performance.now() - t).toBeLessThan(budget(1_000));
    expect(out).toBe('앞 글 ');
    expect(f.hidden).toBe('<think>'.length + 300_000);
  });

  it('여러 사고 덩이, 닫는 태그 뒤 빈칸이 다음 조각으로 이어져도, 태그 같은 글은 보인다', () => {
    const f = createThinkFilter();
    const chunks = ['가<think>하나</think>', '  ', '\n나<thi', 'nk>둘</think', '>다 </b> <i>라</i> <thin'];
    const out = chunks.map((c) => f.push(c)).join('') + f.flush();
    expect(out).toBe('가나다 </b> <i>라</i> <thin');
  });

  it('숨긴 사고 글도 답 상한에 센다: 닫지 않은 <think> 뒤 6만 자면 끊고 알린다', async () => {
    reply = `<think>${'생'.repeat(60_000)}`;
    await expect(ask({ messages: [{ role: 'user', content: '안녕' }], maxTokens: 100, signal: signal(), stream: false })).rejects.toThrow(ANSWER_TOO_LONG);
  });

  it('상한 안의 사고 글은 그대로 거르고 답만 준다', async () => {
    reply = `<think>${'생'.repeat(1_000)}</think>\n\n서울입니다.`;
    const r = await ask({ messages: [{ role: 'user', content: '안녕' }], maxTokens: 100, signal: signal(), stream: false });
    expect(r.text).toBe('서울입니다.');
  });
});

/** 흐름이 아닌 답을 보내는 서버: 모드마다 응답을 정한다 */
type Mode = 'json' | 'html' | 'empty-sse' | 'noline';
async function oddServer(): Promise<{ url: string; set: (m: Mode) => void; close: () => Promise<void> }> {
  let mode: Mode = 'json';
  const server: Server = createServer((req, res) => {
    req.resume();
    req.on('end', async () => {
      if (!req.url?.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return; }
      if (mode === 'json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"say": "다 했습니다", "calls": []}' }, finish_reason: 'stop' }] }));
      } else if (mode === 'html') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body>로그인이 필요합니다</body></html>');
      } else if (mode === 'empty-sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      } else {
        // 줄바꿈 없는 5MB 한 줄
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: ');
        const blk = 'x'.repeat(65_536);
        for (let sent = 0; sent < 5_000_000 && !res.destroyed; sent += blk.length) {
          if (!res.write(blk)) await new Promise((r) => res.once('drain', r));
        }
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    set: (m) => { mode = m; },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

describe('L1·L2: 흐름이 아닌 답·빈 답·줄바꿈 없는 큰 답', () => {
  let odd: Awaited<ReturnType<typeof oddServer>>;
  beforeAll(async () => {
    odd = await oddServer();
    await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${odd.url}/v1`, model: 'test-model' } } });
  });
  afterAll(async () => {
    await odd.close();
    await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } } });
  });
  const tools = [{ name: 'find_text', description: '글 찾기', inputSchema: { type: 'object', properties: { find: { type: 'string' } }, required: ['find'] } }];
  const step = () => agentStep({ system: '역할', tools, events: [{ role: 'user', text: '찾아 줘' }] }, signal());

  it('JSON 한 덩이로 답하면 그 답을 읽는다', async () => {
    odd.set('json');
    const r = await ask({ messages: [{ role: 'user', content: '안녕' }], signal: signal(), stream: false });
    expect(r.text).toBe('{"say": "다 했습니다", "calls": []}');
    expect((await step()).text).toBe('다 했습니다');
  });

  it('흐름도 JSON 도 아닌 답(HTML)은 빈 답으로 넘기지 않고 형식을 읽지 못했다고 알린다', async () => {
    odd.set('html');
    await expect(ask({ messages: [{ role: 'user', content: '안녕' }], signal: signal(), stream: false })).rejects.toThrow(/응답 형식\(text\/html\)을 읽지 못했습니다/);
  });

  it('빈 답이면 작업 AI 한 차례는 "끝"이 아니라 빈 답이라고 알린다', async () => {
    odd.set('empty-sse');
    await expect(step()).rejects.toThrow(/빈 답을 보내 일을 하지 못했습니다/);
  });

  it('줄바꿈 없는 큰 답은 한 줄 상한(4백만 자)에서 멈춘다', async () => {
    odd.set('noline');
    await expect(ask({ messages: [{ role: 'user', content: '안녕' }], signal: signal(), stream: false })).rejects.toThrow(/줄바꿈 없이 너무 긴 응답/);
  });
});

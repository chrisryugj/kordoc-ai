/** 63차 남은 것: AI 를 부르는 쪽이 시간 상한(ai.timeout_ms)을 범위 검사 없이 받던 것.
 *  설정·정책 쪽은 0.1초~60분 정수만 받지만, 설정을 거치지 않고 넘어온 0·NaN·1e10 이면 응답 멈춤 타이머가 바로 울려 곧바로 실패했다 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r63b-timeout-');

import { createOpenAiProvider } from '../src/infra/llm/openai.js';
import { aiTimeoutMs } from '../src/infra/llm/types.js';

/** 0.2초 뒤에야 답을 흘리는 서버 */
let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (!req.url?.includes('/chat/completions')) { res.writeHead(404); res.end(); return; }
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '됐습니다' } }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      }, 200);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const chat = (ms: number) => createOpenAiProvider({ base_url: base, api_key: '', model: 'm', vision_model: '' }, ms)
  .chat({ messages: [{ role: 'user', content: '안녕' }], signal: new AbortController().signal });

describe('AI 호출 쪽 시간 상한', () => {
  it.each([0, -1, Number.NaN, 1e10, 99, 2.5])('범위 밖 %s 는 기본값(180초)으로 받아 느린 서버의 답을 기다린다', async (ms) => {
    expect(await chat(ms)).toBe('됐습니다');
  });

  it('설정 쪽과 같은 범위: 0.1초~60분 정수만 그대로', () => {
    expect(aiTimeoutMs(100)).toBe(100);
    expect(aiTimeoutMs(3_600_000)).toBe(3_600_000);
    for (const v of [0, -5, 99, 3_600_001, 1e10, 2.5, Number.NaN, Number.POSITIVE_INFINITY, '5000', undefined]) expect(aiTimeoutMs(v)).toBe(180_000);
  });
});

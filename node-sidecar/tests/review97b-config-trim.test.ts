/** 손으로 고친 settings.json·기관 배포 설정의 AI 주소·모델 끝에 빈칸이 딸리면 연결이 실패하던 것.
 *  화면은 저장할 때 다듬지만(1회차), 파일에 적힌 "http://10.0.0.5:8000/v1 " 은 그대로 "/v1%20/chat/completions" 를 불렀다 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { getSettings, reload } from '../src/infra/config.js';
import { call } from './doc-helpers.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r97b-config-');
const asked: Array<{ url: string; model?: string }> = [];
let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      let model: string | undefined;
      try { model = JSON.parse(body).model; } catch { /* 본문 없는 요청 */ }
      asked.push({ url: req.url ?? '', model });
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '연결되었습니다' } }] }));
      } else {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":"not found"}');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  mkdirSync(dir, { recursive: true });
  process.env.KORDOC_AI_DATA_DIR = dir;
});
afterAll(() => { delete process.env.KORDOC_AI_POLICY; server.close(); });

describe('AI 주소·모델의 앞뒤 빈칸', () => {
  it('손으로 고친 settings.json: 빈칸을 뗀 주소·모델로 부른다', async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ privacy: { offline: false }, ai: { provider: 'openai', timeout_ms: 5000, openai: { base_url: `${base} `, model: ' gemma4\t', vision_model: 'llava ' } } }));
    reload();
    expect(getSettings().ai.openai).toMatchObject({ base_url: base, model: 'gemma4', vision_model: 'llava' });
    const r = await call('ai_test');
    // Ollama 인지 묻는 /api/version 이 먼저 올 수 있다
    expect(asked.every((a) => !/%20|\s/.test(a.url))).toBe(true);
    const chat = asked.filter((a) => a.url === '/v1/chat/completions');
    expect(chat).toHaveLength(1);
    expect(chat[0].model).toBe('gemma4');
    expect(r).toMatchObject({ ok: true, sample: '연결되었습니다' });
  });

  it('기관 배포 설정의 고정 주소·모델도 같다', () => {
    writeFileSync(join(dir, 'settings.json'), '{}');
    const policy = join(dir, 'policy.json');
    writeFileSync(policy, JSON.stringify({ version: 1, locked: { ai: { provider: 'local', local: { base_url: ` ${base}/ `, model: 'gemma4 ' } } }, defaults: { ai: { anthropic: { model: ' claude-opus-5-6 ' } } } }));
    process.env.KORDOC_AI_POLICY = policy;
    reload();
    const ai = getSettings().ai;
    expect(ai.local).toMatchObject({ base_url: `${base}/`, model: 'gemma4' });
    expect(ai.anthropic.model).toBe('claude-opus-5-6');
  });
});

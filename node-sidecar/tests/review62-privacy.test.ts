import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { setupEnv } from './doc-helpers.js';
import { wipeTraces } from '../src/core/privacy/wipe.js';
import { createClaudeCodeProvider } from '../src/infra/llm/claude-code.js';
import { createGeminiCliProvider } from '../src/infra/llm/gemini-cli.js';
import { createCodexProvider } from '../src/infra/llm/codex.js';
import { netLogSnapshot } from '../src/infra/net-guard.js';

it('작업 흔적 지우기는 종료된 가림·명령 작업 사본을 지우고 작업 중이면 알린다', () => {
  const { work, data } = setupEnv();
  const live = 'kordoc-cli-' + process.pid + '-ABC123';
  for (const name of ['kordoc-redact-Tt998A', 'kordoc-cli-Vv987Z', 'kordoc-cli-2147483647-aab123', live, 'kordoc-cli-user']) {
    mkdirSync(join(work, name));
    writeFileSync(join(work, name, name.startsWith('kordoc-cli-') ? 'stdout' : 'work.hwpx'), '시험');
  }
  writeFileSync(join(work, 'kordoc-redact-Tt998A', '.1771234567890_가림.hwpx'), '손질 중');
  writeFileSync(join(work, 'kordoc-redact-Tt998A', '.kordoc-8932b536-69a9-49e1-b542-de5de6f92e80.tmp'), '저장 중');
  mkdirSync(join(work, 'kordoc-redact-Abcdef'));
  writeFileSync(join(work, 'kordoc-redact-Abcdef', '사용자문서.hwpx'), '보존');
  expect(wipeTraces({ data, temp: work })).toEqual({ removed: 3, skipped: 1 });
  expect(readdirSync(work).sort()).toEqual([live, 'kordoc-cli-user', 'kordoc-redact-Abcdef'].sort());
});

it.each([createCodexProvider, createClaudeCodeProvider, createGeminiCliProvider])('$name 프로그램을 찾지 못했으면 외부 요청으로 세지 않는다', async (create) => {
  setupEnv();
  const count = netLogSnapshot().external_sent;
  const provider = create({ model: '', cli_path: '' }, 1000, { find: async () => null });
  await expect(provider.chat({ messages: [], signal: new AbortController().signal })).rejects.toMatchObject({ kind: 'not-installed' });
  expect(netLogSnapshot().external_sent).toBe(count);
});

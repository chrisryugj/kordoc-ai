/** 65차: 환경 변수 KORDOC_AI_POLICY 로 배포한 기관 정책이 앱이 등록한 MCP 엔진에는 걸리지 않아, 고정한 가리기·폐쇄망 모드가 그쪽에서 풀렸다.
 *  AI 프로그램은 정해진 환경 변수만 자식에게 넘긴다 → 등록에 함께 적고, 정책이 오기 전에 한 등록은 앱이 앱 데이터에 적어 둔 자리로 따른다 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setupEnv } from './doc-helpers.js';
import { tempDir } from './tmp-dirs.js';
import { installMcpConfig } from '../src/core/mcp-setup/index.js';
import { followAppPolicy, getSettings, noteAppPolicy, reload, reloadIfChanged } from '../src/infra/config.js';
import { mcpBlocked } from '../src/infra/net-guard.js';

const KEYS = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'CODEX_HOME', 'KORDOC_AI_POLICY'] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
let home = '';
let data = '';
let policy = '';
beforeAll(() => {
  const env = setupEnv();
  data = env.data;
  policy = join(env.base, 'policy.json');
  home = tempDir('kordoc-r65-home-');
  delete process.env.CODEX_HOME;
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') });
  for (const d of ['.codex', '.cursor']) mkdirSync(join(home, d), { recursive: true });
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
const lock = (locked: object) => writeFileSync(policy, JSON.stringify({ version: 1, locked }));

describe('환경 변수로 준 기관 정책과 MCP 엔진', () => {
  it('등록에 정책 파일 자리를 함께 적고, 정책을 거둔 뒤 다시 연결하면 뺀다', async () => {
    lock({ ai: { redact_before_cloud: true } });
    process.env.KORDOC_AI_POLICY = policy;
    reload();
    expect((await installMcpConfig(['cursor', 'codex'])).installed).toEqual(['cursor', 'codex']);
    const cursor = () => JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf-8')).mcpServers['kordoc-ai'].env;
    const codex = () => readFileSync(join(home, '.codex', 'config.toml'), 'utf-8');
    expect(cursor().KORDOC_AI_POLICY).toBe(policy);
    expect(codex()).toContain(`KORDOC_AI_POLICY = ${JSON.stringify(policy)}`);
    delete process.env.KORDOC_AI_POLICY;
    reload();
    await installMcpConfig(['cursor', 'codex']);
    expect(cursor().KORDOC_AI_POLICY).toBeUndefined();
    expect(codex()).not.toContain('KORDOC_AI_POLICY');
  });

  it('정책이 오기 전에 등록한 MCP 엔진(변수 없음)도 앱 엔진이 적어 둔 자리의 정책을 따르고, 도는 중에 바뀌어도 따른다', () => {
    // MCP 엔진: 앱이 적어 둔 것이 없으면 정책도 없다
    delete process.env.KORDOC_AI_POLICY;
    followAppPolicy();
    reload();
    expect(mcpBlocked()).toBeNull();
    // 앱 엔진이 정책 변수를 받아 떴다
    lock({ privacy: { offline: true } });
    process.env.KORDOC_AI_POLICY = policy;
    noteAppPolicy();
    delete process.env.KORDOC_AI_POLICY;
    expect(reloadIfChanged()).toBe(true);
    expect(getSettings().policy?.locked).toEqual(['privacy.offline']);
    expect(mcpBlocked()).toMatch(/폐쇄망 모드/);
    // 앱 엔진이 적는 중이거나 디스크가 차 빈 파일이 됐다: "정책 없음"이 아니라 모름이라 지금 정책을 그대로 둔다
    writeFileSync(join(data, 'policy-path.txt'), '');
    reloadIfChanged();
    expect(mcpBlocked()).toMatch(/폐쇄망 모드/);
    // 기관이 변수를 거두고 앱이 다시 떴다: 적어 둔 것도 지워진다
    delete process.env.KORDOC_AI_POLICY;
    noteAppPolicy();
    expect(existsSync(join(data, 'policy-path.txt'))).toBe(false);
    expect(reloadIfChanged()).toBe(true);
    expect(getSettings().policy).toBeUndefined();
  });
});

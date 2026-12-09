/** 51차 리뷰: MCP 연결 등록 (가짜 HOME). MCP-8 Codex config.toml 한 줄 표·다시 연결 때 사용자 키·주석, MCP-9 폴더 제한이 다시 연결 때 말없이 풀림 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setupEnv } from './doc-helpers.js';
import { tempDir } from './tmp-dirs.js';
import { detectMcpEnv, installMcpConfig, withTomlServer } from '../src/core/mcp-setup/index.js';

const KEYS = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'CODEX_HOME'] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
let home: string;

beforeAll(() => {
  setupEnv();
  home = tempDir('kordoc-r51-home-');
  delete process.env.CODEX_HOME;
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') });
  mkdirSync(join(home, '.codex'), { recursive: true });
  mkdirSync(join(home, '.cursor'), { recursive: true });
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const codex = () => join(home, '.codex', 'config.toml');

describe('MCP-8 Codex config.toml', () => {
  it('mcp_servers 를 한 줄 표로 쓴 설정은 고치지 않고 할 일을 알린다 (고치면 표를 두 번 적어 Codex 가 설정을 못 읽었다)', async () => {
    const src = 'model = "o4"\nmcp_servers = { other = { command = "x", args = [] } }\n';
    writeFileSync(codex(), src);
    const r = await installMcpConfig(['codex']);
    expect(r.installed).toEqual([]);
    expect(r.failed[0].error).toMatch(/한 줄 표.*\[mcp_servers\.서버이름\] 꼴의 표로 나눠 적은 뒤 다시 연결하세요/);
    expect(readFileSync(codex(), 'utf-8')).toBe(src);
  });

  it('다시 연결하면 우리 표의 command·args·env 만 바꾸고, 사용자가 넣은 키·env 열쇠·다음 표의 머리 주석은 둔다', async () => {
    writeFileSync(codex(), [
      'model = "o4"',
      '',
      '[mcp_servers.kordoc-ai]',
      'command = "/old/node"',
      'args = [',
      '  "/old/bundle.mjs",',
      '  "--mcp",',
      ']',
      'env = { KORDOC_OFFLINE = "1", HTTPS_PROXY = "http://proxy.gaon:8080" }',
      'tool_timeout_sec = 600',
      'startup_timeout_sec = 30',
      '',
      '# 사내 서버',
      '[mcp_servers.other]',
      'command = "x"',
      '',
    ].join('\n'));
    const r = await installMcpConfig(['codex']);
    expect(r.installed).toEqual(['codex']);
    const after = readFileSync(codex(), 'utf-8');
    expect(after).toMatch(/tool_timeout_sec = 600\nstartup_timeout_sec = 30/);
    expect(after).toMatch(/# 사내 서버\n\[mcp_servers\.other\]\ncommand = "x"/);
    expect(after).toContain(`command = ${JSON.stringify(process.execPath)}`);
    expect(after).not.toMatch(/\/old\/|"--mcp",\n\]/);
    // 사용자 env 열쇠는 두고, 우리 열쇠는 지금 값으로 (폐쇄망 모드가 아니면 KORDOC_OFFLINE 은 뺀다)
    expect(after).toContain('HTTPS_PROXY = "http://proxy.gaon:8080"');
    expect(after).not.toContain('KORDOC_OFFLINE');
    expect(after).toContain('KORDOC_MODEL_CACHE');
    expect((after.match(/^\[mcp_servers\.kordoc-ai\]$/gm) ?? []).length).toBe(1);
    expect((await detectMcpEnv()).clients.find((c) => c.id === 'codex')).toMatchObject({ configured: true });
    // 한 번 더 연결해도 그대로 (늘어나거나 줄지 않는다)
    await installMcpConfig(['codex']);
    expect(readFileSync(codex(), 'utf-8')).toBe(after);
  });

  it('표 밖에 따로 적힌 우리 서버(점 키)는 빼고, 표가 없으면 끝에 하나 붙인다', () => {
    const out = withTomlServer('model = "o4"\nmcp_servers.kordoc-ai.command = "dotted"\n\n# 사내 서버\n[mcp_servers.other]\ncommand = "x"\n', { A: '1' });
    expect(out).not.toContain('dotted');
    expect(out).toMatch(/# 사내 서버\n\[mcp_servers\.other\]/);
    expect(out.trimEnd().endsWith('env = { A = "1" }')).toBe(true);
  });
});

describe('MCP-9 폴더 제한', () => {
  it('detect 가 도구별 지금 제한을 싣고, 제한을 풀거나 다른 폴더로 넓히는 다시 연결은 묻기 전에는 하지 않는다', async () => {
    const root = tempDir('kordoc-r51-root-');
    const cfg = join(home, '.cursor', 'mcp.json');
    expect((await installMcpConfig(['cursor'], root)).installed).toEqual(['cursor']);
    writeFileSync(codex(), '');
    await installMcpConfig(['codex'], root);
    const env = await detectMcpEnv();
    expect(env.clients.find((c) => c.id === 'cursor')?.root).toBe(root);
    expect(env.clients.find((c) => c.id === 'codex')?.root).toBe(root);
    // 화면 기본값("제한 없음")으로 다시 연결: 쓰지 않고 wider 로 돌려준다
    const loose = await installMcpConfig(['cursor', 'codex']);
    expect(loose.installed).toEqual([]);
    expect(loose.wider).toEqual([{ client: 'cursor', root }, { client: 'codex', root }]);
    expect(JSON.parse(readFileSync(cfg, 'utf-8')).mcpServers['kordoc-ai'].env.KORDOC_ROOT).toBe(root);
    // 다른 폴더도 넓히는 것
    expect((await installMcpConfig(['cursor'], tempDir('kordoc-r51-other-'))).wider).toHaveLength(1);
    // 안쪽 폴더로 좁히는 것·같은 폴더는 묻지 않는다
    const inner = join(root, '안쪽');
    expect((await installMcpConfig(['cursor'], inner)).installed).toEqual(['cursor']);
    expect(JSON.parse(readFileSync(cfg, 'utf-8')).mcpServers['kordoc-ai'].env.KORDOC_ROOT).toBe(inner);
    // 사용자가 넓히기를 고르면(allow_wider) 푼다
    const ok = await installMcpConfig(['cursor'], undefined, { allowWider: true });
    expect(ok.installed).toEqual(['cursor']);
    expect(JSON.parse(readFileSync(cfg, 'utf-8')).mcpServers['kordoc-ai'].env.KORDOC_ROOT).toBeUndefined();
    expect((await detectMcpEnv()).clients.find((c) => c.id === 'cursor')?.root).toBeUndefined();
  });
});

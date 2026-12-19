/** 66차: Codex config.toml 다시 연결이 사용자 env·설정을 깨거나 지웠다
 *  - 따옴표 열쇠("ProgramFiles(x86)")를 따옴표 없이 써서 Codex 가 설정 파일 전체를 못 읽었다("MY.KEY" 는 점 키가 됐다)
 *  - 못 읽는 쌍('LIT_KEY' 열쇠, \U 이스케이프, 여러 줄 글)은 말없이 사라졌다
 *  - [mcp_servers] 안의 한 줄 표(kordoc-ai = { … })는 통째로 새로 써서 startup_timeout_sec·HTTPS_PROXY 가 사라졌다 */
import { describe, expect, it } from 'vitest';
import { withTomlServer } from '../src/core/mcp-setup/index.js';

const env = { KORDOC_MODEL_CACHE: '/cache' };

describe('Codex 설정 다시 쓰기', () => {
  it('따옴표 열쇠는 따옴표째 쓴다', () => {
    const out = withTomlServer('[mcp_servers.kordoc-ai]\ncommand = "/old/node"\nargs = ["/old/bundle.mjs", "--mcp"]\nenv = { "ProgramFiles(x86)" = "C:\\\\PF86", "MY.KEY" = "v", "키" = "값" }\ntool_timeout_sec = 120\n', env);
    expect(out).toContain('"ProgramFiles(x86)" = "C:\\\\PF86"');
    expect(out).toContain('"MY.KEY" = "v"');
    expect(out).toContain('"키" = "값"');
    expect(out).toContain('KORDOC_MODEL_CACHE = "/cache"');
    expect(out).toContain('tool_timeout_sec = 120');
  });

  it('작은따옴표 열쇠·\\U 이스케이프는 읽고, 못 읽는 쌍은 글 그대로 남긴다', () => {
    const out = withTomlServer('[mcp_servers.kordoc-ai]\ncommand = "/old/node"\nargs = ["/old/bundle.mjs", "--mcp"]\nenv = { GREETING = "hi \\U0001F600", \'LIT_KEY\' = "x", ODD = """multi""" }\n', env);
    expect(out).toContain('GREETING = "hi 😀"');
    expect(out).toContain('LIT_KEY = "x"');
    expect(out).toContain('ODD = """multi"""');
  });

  it('[mcp_servers] 안 한 줄 표의 설정과 env 를 새 표로 옮긴다', () => {
    const out = withTomlServer('[mcp_servers]\nkordoc-ai = { command = "/old/node", args = ["/old/bundle.mjs", "--mcp"], startup_timeout_sec = 60, env = { HTTPS_PROXY = "http://proxy:8080" } }\n', env);
    expect(out).toContain('[mcp_servers.kordoc-ai]');
    expect(out).toContain('startup_timeout_sec = 60');
    expect(out).toContain('HTTPS_PROXY = "http://proxy:8080"');
    expect(out).not.toContain('/old/node');
  });
});

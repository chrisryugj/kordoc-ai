/** 65차: MCP 도구가 도는 사이 앱에서 폐쇄망 모드를 켜도 그 호출의 문서 글이 바깥 AI 로 나갔다(500쪽 PDF 에서 19,182자).
 *  결과를 내주기 바로 앞에 설정을 다시 본다 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const during = vi.hoisted(() => ({ run: () => {} }));
vi.mock('../src/core/converter/index.js', async (orig) => {
  const real = await orig<typeof import('../src/core/converter/index.js')>();
  return { ...real, convert: async (...a: Parameters<typeof real.convert>) => { const r = await real.convert(...a); during.run(); return r; } };
});

import { setupEnv } from './doc-helpers.js';
import { createMcpHandler } from '../src/mcp/server.js';
import { reload } from '../src/infra/config.js';
import { muteNotifications } from '../src/infra/progress.js';
import { registerAllMethods } from '../src/rpc/methods/index.js';
import { RpcRouter } from '../src/rpc/router.js';

muteNotifications();
const router = new RpcRouter();
registerAllMethods(router);
const handler = createMcpHandler(router, { version: 't' });
let env: ReturnType<typeof setupEnv>;
let doc = '';
let policy = '';
const user = (over: object = {}) => writeFileSync(join(env.data, 'settings.json'), JSON.stringify({ version: 2, convert: { output_dir: env.out }, ...over }));
beforeAll(() => {
  env = setupEnv();
  doc = join(env.work, '민원.md');
  policy = join(env.base, 'policy.json');
  writeFileSync(doc, '# 민원 접수\n\n대외비 본문, 연락처 010-1234-5678\n');
});
beforeEach(() => { delete process.env.KORDOC_AI_POLICY; during.run = () => {}; user(); reload(); });
let id = 0;
/** 문서를 만든 바로 뒤에 after 가 도는 핸들러 */
const routerOf = (after: () => void) => {
  const r = new RpcRouter();
  registerAllMethods(r);
  const real = r.dispatch.bind(r);
  r.dispatch = async (...a: Parameters<typeof real>) => { const x = await real(...a); if (a[0] === 'generate_hwpx') after(); return x; };
  return createMcpHandler(r, { version: 't' });
};
const read = async () => {
  const r = await handler({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'read_document', arguments: { path: doc } } });
  const res = r!.result as { content: Array<{ text: string }>; isError: boolean };
  return { text: res.content[0].text, isError: res.isError };
};

describe('도구가 도는 사이 바뀐 설정', () => {
  it('바뀌지 않았으면 결과를 그대로 준다', async () => {
    const r = await read();
    expect(r.isError).toBe(false);
    expect(r.text).toContain('대외비 본문');
  });

  it('폐쇄망 모드를 켜면 그 호출의 문서 글도 내주지 않는다', async () => {
    during.run = () => user({ privacy: { offline: true } });
    const r = await read();
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/폐쇄망 모드라/);
    expect(r.text).not.toContain('대외비');
  });

  it('그 호출이 이미 만든 파일은 남아 있다고 알린다 (말없이 막으면 다시 불러 같은 문서를 또 만든다)', async () => {
    const make = routerOf(() => user({ privacy: { offline: true } }));
    const r = await make({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'write_document', arguments: { markdown: '# 계획\n\n1. 대외비 내용', preset: 'report' } } });
    const res = r!.result as { content: Array<{ text: string }>; isError: boolean };
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/폐쇄망 모드라.*이 호출이 만든 파일은 저장 폴더에 남아 있습니다/);
    expect(readdirSync(env.out).filter((n) => n.endsWith('.hwpx'))).toHaveLength(1);
    during.run = () => user({ privacy: { offline: true } });
    expect((await read()).text).not.toMatch(/만든 파일/);
  });

  it('기관 정책이 가리기를 고정하면 가리지 않은 글을 내주지 않고 다시 부르게 한다, 다시 부르면 가려서 준다', async () => {
    during.run = () => writeFileSync(policy, JSON.stringify({ version: 1, locked: { ai: { redact_before_cloud: true } } }));
    process.env.KORDOC_AI_POLICY = policy;
    const r = await read();
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/설정이 바뀌어.*다시 부르세요/);
    expect(r.text).not.toContain('010-1234-5678');
    during.run = () => {};
    expect((await read()).text).toContain('010-●●●●-5678');
  });
});

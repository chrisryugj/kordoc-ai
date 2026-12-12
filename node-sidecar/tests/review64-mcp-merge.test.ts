/** 64차: MCP·작업 AI 의 mail_merge 도구가 장수를 묻지 않고 명부 줄 수만큼 문서를 만들었다 → 20장을 넘으면 장수(count)를 확인받은 뒤에만 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, sample, setupEnv } from './doc-helpers.js';
import { runWorkTool, type Dispatch } from '../src/core/agent-tools/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const sent: string[] = [];
const dispatch: Dispatch = (m, p) => { sent.push(m); return call(m, p as Record<string, unknown>); };
let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe('mail_merge 도구 장수 확인', () => {
  it('명부가 20줄을 넘으면 만들지 않고 장수 확인을 요청한다, count 를 맞춰 주면 만든다', async () => {
    const csv = join(env.work, '청구인.csv');
    writeFileSync(csv, `청구인 성명,주소\n${Array.from({ length: 21 }, (_, i) => `가온${i},가온시 중앙로 ${i}`).join('\n')}\n`);
    const template_path = sample('3-민원서류_정보공개 청구서.hwpx');
    sent.length = 0;
    const ask = await runWorkTool('mail_merge', { template_path, data_path: csv }, dispatch);
    expect(ask.output).toContain('문서 21장');
    expect(ask.output).toContain('count 에 21');
    expect(sent).not.toContain('mail_merge');
    const wrong = await runWorkTool('mail_merge', { template_path, data_path: csv, count: 5 }, dispatch);
    expect(wrong.output).toContain('count 에 21');
    const r = await runWorkTool('mail_merge', { template_path, data_path: csv, count: 21 }, dispatch);
    expect(r.output).toContain('만든 문서 21개');
  }, 120_000);

  it('20줄 이하는 묻지 않고 만든다', async () => {
    const csv = join(env.work, '셋.csv');
    writeFileSync(csv, '청구인 성명,주소\n가온,가온시 1\n나래,가온시 2\n');
    const r = await runWorkTool('mail_merge', { template_path: sample('3-민원서류_정보공개 청구서.hwpx'), data_path: csv }, dispatch);
    expect(r.output).toContain('만든 문서 2개');
    expect(readdirSync(env.out).length).toBeGreaterThan(0);
  }, 60_000);
});

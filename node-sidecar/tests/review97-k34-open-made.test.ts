/** 97차 k34: 작업 AI 의 결과 열기(open_result)가 붙인 받은 문서도 기본 프로그램으로 열었다.
 *  받은 "협조 요청.docx" 를 붙이고 "요약해 줘" 만 시켜도, 문서 속 글을 따른 모델이 open_result 를 부르면 그 문서가 Word 로 열렸다
 *  (받은 워드·엑셀 문서를 기본 프로그램으로 여는 것은 사용자가 정할 일이다. 도구 설명도 "만든 파일을" 연다고 적혀 있다)
 *  → 이 대화에서 앱이 만든 파일(화면이 넘기는 scope.made)만 연다 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWorkTool, type Dispatch } from '../src/core/agent-tools/index.js';
import { registerAgent } from '../src/rpc/methods/agent.js';
import { RpcRouter } from '../src/rpc/router.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-ai-k34-open-');
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-k34-open-data-');
const got = join(dir, '협조 요청.docx');
const sheet = join(dir, '명단.xlsx');
const made = join(dir, '협조 요청_요약.hwpx');
const alias = join(dir, '요약 바로가기.hwpx');

beforeAll(() => {
  for (const f of [got, sheet, made]) writeFileSync(f, 'PK');
  symlinkSync(got, alias);
});

const opened = () => vi.fn(async () => true) as unknown as Dispatch;
const said = ['붙인 문서 요약해 줘'];

describe('open_result: 이 대화에서 만든 파일만 연다', () => {
  it('붙인 받은 문서(.docx·.xlsx)는 열지 않고, 사용자에게 직접 열어 달라고 하라고 알린다', async () => {
    const d = opened();
    for (const path of [got, sheet]) {
      const r = await runWorkTool('open_result', { path }, d, { app: true, scope: { files: [got, sheet], said, made: [made] } });
      expect(r.isError, path).toBe(true);
      expect(r.output).toMatch(/이 대화에서 만든 파일만 엽니다/);
      expect(r.output).toMatch(/사용자에게/);
      expect(r.output).not.toMatch(/[—–]/);
    }
    expect(d).not.toHaveBeenCalled();
  });

  it('이 대화에서 만든 파일은 연다 (경로의 대소문자·NFD 차이는 같은 파일)', async () => {
    const d = opened();
    const r = await runWorkTool('open_result', { path: made }, d, { app: true, scope: { files: [got], said, made: [made.normalize('NFD')] } });
    expect(r.isError).toBeFalsy();
    expect(d).toHaveBeenCalledWith('open_file', { path: made });
  });

  it('만든 파일 이름의 링크가 받은 문서를 가리키면 열지 않는다', async () => {
    const d = opened();
    const r = await runWorkTool('open_result', { path: alias }, d, { app: true, scope: { files: [dir], said, made: [made] } });
    expect(r.isError).toBe(true);
    expect(d).not.toHaveBeenCalled();
  });

  it('화면이 만든 파일 목록을 넘기지 않은 호출(옛 화면)은 아무것도 열지 않는다', async () => {
    const d = opened();
    const r = await runWorkTool('open_result', { path: made }, d, { app: true, scope: { files: [made], said } });
    expect(r.isError).toBe(true);
    expect(d).not.toHaveBeenCalled();
  });

  it('RPC agent_tool_run 이 scope.made 를 읽는다', async () => {
    const router = new RpcRouter();
    const calls: string[] = [];
    router.register('open_file', async (p) => { calls.push(String((p as { path: string }).path)); return true; });
    registerAgent(router);
    const no = await router.dispatch('agent_tool_run', { name: 'open_result', input: { path: got }, scope: { files: [got], said, made: [made] } }, 1);
    expect((no.result as { isError?: boolean }).isError).toBe(true);
    const yes = await router.dispatch('agent_tool_run', { name: 'open_result', input: { path: made }, scope: { files: [got], said, made: [made] } }, 2);
    expect((yes.result as { isError?: boolean }).isError).toBeFalsy();
    expect(calls).toEqual([made]);
  });
});

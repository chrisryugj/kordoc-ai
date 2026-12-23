/** 63차 리뷰 의심 확인: AI 가 붙인 폴더의 .html·결과 이름의 링크를 기본 프로그램으로 열게 할 수 있는가 (프로그램은 띄우지 않는다: child_process 가짜) */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { chmodSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const launched = vi.fn();
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: (cmd: string, args: string[], _opts: unknown, cb: unknown) => {
    launched(cmd, args);
    if (typeof cb === 'function') (cb as (e: unknown) => void)(null);
    return { kill: vi.fn() };
  },
}));

import { runWorkTool, type Dispatch } from '../src/core/agent-tools/index.js';
import { registerSystem } from '../src/rpc/methods/system.js';
import { RpcRouter } from '../src/rpc/router.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-ai-r63-open-');
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r63-open-data-');
const html = join(dir, '안내.html');
const tool = join(dir, 'tool');
const link = join(dir, '보고.pdf');
const pdf = join(dir, '결과.pdf');

beforeAll(() => {
  writeFileSync(html, '<script>alert(1)</script>');
  writeFileSync(tool, '#!/bin/sh\necho hi\n');
  chmodSync(tool, 0o755);
  writeFileSync(pdf, '%PDF-1.4\n');
  symlinkSync(tool, link);
});

// 97차 k34 부터: 붙인 폴더에 있던 결과 형식 파일도 이 대화에서 만든 것(made)일 때만 연다 (review97-k34-open-made)
const scope = { files: [dir], said: ['이 폴더 문서 정리해 줘'], made: [html, link, pdf] };

describe('open_result: AI 가 여는 파일', () => {
  it('이 대화에서 만든 것이어도 .html·결과 이름의 링크(실행 파일)는 열지 않는다, 만든 결과 PDF 는 연다', async () => {
    const d = vi.fn(async () => true) as unknown as Dispatch;
    const a = await runWorkTool('open_result', { path: html }, d, { app: true, scope });
    expect(a.isError).toBe(true);
    expect(a.output).toMatch(/만든 결과 파일.*만 열 수 있습니다/);
    const b = await runWorkTool('open_result', { path: link }, d, { app: true, scope });
    expect(b.isError).toBe(true);
    expect(d).not.toHaveBeenCalled();
    const c = await runWorkTool('open_result', { path: pdf }, d, { app: true, scope });
    expect(c.isError).toBeFalsy();
    expect(d).toHaveBeenCalledWith('open_file', { path: pdf });
  });

  it('붙인 폴더에 있던 PDF 는 이 대화에서 만든 것이 아니면 열지 않는다', async () => {
    const d = vi.fn(async () => true) as unknown as Dispatch;
    const r = await runWorkTool('open_result', { path: pdf }, d, { app: true, scope: { files: [dir], said: ['이 폴더 문서 정리해 줘'], made: [] } });
    expect(r.isError).toBe(true);
    expect(d).not.toHaveBeenCalled();
  });
});

describe.skipIf(process.platform === 'win32')('open_file: 링크는 실제 경로의 형식으로', () => {
  it('.pdf 이름 링크가 실행 파일을 가리키면 띄우지 않고 알린다', async () => {
    const noLaunch = process.env.KORDOC_AI_NO_LAUNCH;
    delete process.env.KORDOC_AI_NO_LAUNCH;
    try {
      const router = new RpcRouter();
      registerSystem(router);
      launched.mockClear();
      const r = await router.dispatch('open_file', { path: link });
      expect(r.error?.message).toMatch(/다른 형식의 파일을 가리키는 링크라 열지 않았습니다/);
      expect(launched).not.toHaveBeenCalled();
      const ok = await router.dispatch('open_file', { path: pdf });
      expect(ok.error).toBeUndefined();
      expect(launched).toHaveBeenCalledTimes(1);
    } finally {
      if (noLaunch !== undefined) process.env.KORDOC_AI_NO_LAUNCH = noLaunch;
    }
  });
});

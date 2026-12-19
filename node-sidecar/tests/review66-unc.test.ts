/** 66차: 작업 도구가 네트워크 경로(UNC)를 막기 전에 폴더 제한·맡긴 범위 검사에서 realpath 로 열었다 (Windows 는 그 서버에 NTLM 인증을 보낸다).
 *  맥에서는 "//서버/공유" 꼴로 같은 길을 본다: 글자 검사로 먼저 막아 실제 경로 풀기를 부르지 않는다 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tempDir } from './tmp-dirs.js';
import { runWorkTool } from '../src/core/agent-tools/index.js';

describe('네트워크 경로는 범위 검사 전에 막는다', () => {
  it.each([
    ['MCP 폴더 제한', { root: tempDir('kordoc-r66-unc-') }],
    ['앱 대화 범위', { app: true, scope: { files: [`${tempDir('kordoc-r66-unc-')}/a.hwpx`], said: ['요약해 줘'] } }],
  ])('%s', async (_label, opts) => {
    const seen: string[] = [];
    const orig = fs.realpathSync.native;
    fs.realpathSync.native = ((p: fs.PathLike, ...r: unknown[]) => { seen.push(String(p)); return (orig as (...a: unknown[]) => string)(p, ...r); }) as typeof orig;
    try {
      const r = await runWorkTool('read_document', { path: '//attacker.example/share/report.hwpx' }, (async () => ({})) as never, opts);
      expect(r.isError).toBe(true);
      expect(r.output).toContain('네트워크 경로(UNC)');
      expect(seen.filter((p) => p.includes('attacker'))).toEqual([]);
    } finally {
      fs.realpathSync.native = orig;
    }
  });
});

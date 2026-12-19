/** 66차: 앱 'AI에게 일 시키기' 범위 — 요청에 적은 파일 경로의 위 폴더가 통째로 맡겨졌다.
 *  "…/Desktop/보고서/2026 계획.hwpx 요약해 줘" 뒤 문서 속 지시로 bundle_pdf {paths:[".../Desktop"]} 를 부르면
 *  맡기지 않은 인사기록까지 합본에 들어가 다음 차례에 외부 AI 로 나갔다 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';
import { runWorkTool } from '../src/core/agent-tools/index.js';

const base = realpathSync(tempDir('kordoc-r66-scope-'));
mkdirSync(join(base, 'Desktop', '보고서'), { recursive: true });
mkdirSync(join(base, 'Desktop', '비밀'), { recursive: true });
const file = join(base, 'Desktop', '보고서', '2026 계획.hwpx');
writeFileSync(file, 'x');
writeFileSync(join(base, 'Desktop', '비밀', '인사기록.hwpx'), 'x');
const dispatch = async (m: string) => (m === 'scan_paths' ? { files: [], skipped: 0 } : { output_path: join(base, '합본.pdf'), page_count: 1, failed: [], warnings: [], results: [] });
const run = (name: string, input: Record<string, unknown>, said: string) => runWorkTool(name, input, dispatch as never, { app: true, scope: { files: [], said: [said] } });

describe('적은 파일 경로의 위 폴더는 맡긴 것이 아니다', () => {
  const said = `${file} 요약해 줘`;
  it.each([
    ['bundle_pdf', { paths: [join(base, 'Desktop')] }],
    ['bundle_pdf', { paths: [join(base, 'Desktop', '보고서')] }],
    ['list_documents', { paths: [base] }],
    ['search_documents', { paths: [join(base, 'Desktop')], query: '주민' }],
    ['read_document', { path: join(base, 'Desktop', '비밀', '인사기록.hwpx') }],
  ])('%s %j 는 막는다', async (name, input) => {
    const r = await run(name, input, said);
    expect(r.isError).toBe(true);
    expect(r.output).toMatch(/맡기지 않은/);
  });

  it('적은 그 파일과, 따로 적은 폴더는 연다', async () => {
    for (const [name, input, asked] of [
      ['read_document', { path: file }, said],
      ['bundle_pdf', { paths: [join(base, 'Desktop')] }, `${join(base, 'Desktop')} 폴더의 문서를 합쳐 줘`],
      ['list_documents', { paths: [join(base, 'Desktop', '보고서')] }, `${join(base, 'Desktop', '보고서')}에 있는 문서 목록`],
    ] as const) expect((await run(name, input, asked)).output).not.toMatch(/맡기지 않은/);
  });
});

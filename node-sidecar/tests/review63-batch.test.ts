import { chmodSync, copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertBatch } from '../src/core/converter/index.js';
import { toHwpxBatch } from '../src/core/to-hwpx/index.js';
import { redactBatch } from '../src/core/redact/index.js';
import { sendProgress } from '../src/infra/progress.js';
import { sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn() }));

const locked: string[] = [];
afterEach(() => { for (const d of locked.splice(0)) chmodSync(d, 0o755); });

const messages = () => vi.mocked(sendProgress).mock.calls.map(([d]) => d.message);

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('63차 일괄: 결과 폴더에 쓸 수 없을 때', () => {
  const setup = () => {
    const { work, base } = setupEnv();
    const files = ['1-받은공문_도민체육대회 참가 협조 요청.pdf', '2-결재전점검_연습.hwpx'].map((n) => {
      const to = join(work, n);
      copyFileSync(sample(n), to);
      return to;
    });
    const ro = join(base, 'readonly');
    mkdirSync(ro);
    chmodSync(ro, 0o555);
    locked.push(ro);
    return { files, ro };
  };

  it.each([
    ['convert_batch', (paths: string[], output_dir: string) => convertBatch({ paths, format: 'md', output_dir }, new AbortController().signal)],
    ['to_hwpx_batch', (paths: string[], output_dir: string) => toHwpxBatch({ paths, preset: 'auto', output_dir }, new AbortController().signal)],
    ['redact_batch', (paths: string[], output_dir: string) => redactBatch({ paths, output_dir }, new AbortController().signal)],
  ] as const)('%s: 못 만드는 폴더·읽기 전용 폴더 모두 파일별 결과에 할 일 문장, 문서는 읽지 않는다', async (_name, run) => {
    const { files, ro } = setup();
    for (const dir of [ro, join(ro, '새 결과')]) {
      vi.mocked(sendProgress).mockClear();
      const r = await run(files, dir);
      expect(r.results).toHaveLength(files.length);
      for (const x of r.results) {
        expect(x.ok).toBe(false);
        expect(x.error).toMatch(/권한/);
        expect(x.error).not.toMatch(/EACCES|mkdir|\/Users\//);
      }
      // 끝난 파일 알림은 파일마다, 문서를 읽은 흔적(쪽 진행)은 없다
      expect(vi.mocked(sendProgress).mock.calls.filter(([d]) => d.item)).toHaveLength(files.length);
      expect(messages().some((m) => /읽는 중|되살리는|주소/.test(m))).toBe(false);
    }
    expect(readdirSync(ro)).toEqual([]);
  });
});

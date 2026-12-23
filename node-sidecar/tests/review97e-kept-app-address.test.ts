/** 남긴 곳 수(kept)와 앱 규칙만 잡는 주소 — 엔진(kordoc)이 못 잡고 앱 규칙(rules.ts)만 잡는 주소("가온시 한빛로 123, 202동 303호")를
 *  남길 글로 넣으면 한글 문서 가리기는 그 주소를 남기면서 kept 에는 세지 않았다(같은 문서의 글 파일 사본은 1). 화면은 kept 로
 *  "남길 것 n곳은 가리지 않았습니다" 를 알리므로, 남긴 곳이 놓친 곳처럼 보였다 (r97 5회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const KEEP = '가온시 한빛로 123, 202동 303호';
const DOC = `# 안내\n\n기관 주소: ${KEEP}\n\n신청인 주소: 가온시 누리로 45, 101동 1004호\n`;

describe('앱 규칙만 잡는 주소를 남길 글로 남기면 kept 에 센다', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  it('한글 문서와 글 파일이 같은 수를 알린다', async () => {
    for (const ext of ['md', 'hwpx'] as const) {
      const src = join(env.work, `남길 기관 주소.${ext}`);
      writeFileSync(src, ext === 'md' ? DOC : Buffer.from(await markdownToHwpx(DOC)));
      const dry = await call('redact', { path: src, rules: ['address'], keep: [KEEP], dry_run: true });
      const r = await call('redact', { path: src, rules: ['address'], keep: [KEEP] });
      const out = ext === 'md' ? readFileSync(r.output_path, 'utf8') : await parse(readFileSync(r.output_path)).then((x) => (x.success ? x.markdown : ''));
      expect(out, ext).toContain(`기관 주소: ${KEEP}`);
      expect(out, ext).not.toContain('누리로');
      expect([dry.total, dry.kept, r.total, r.kept, r.residual], ext).toEqual([1, 1, 1, 1, 0]);
    }
  }, 90_000);
});

/** 괄호 뒤 상세주소(r97)와 남길 글 — 남길 글에 기본 주소만 적었는데 문서에는 그 뒤에 동·호가 이어지면, 한글 문서 가리기는
 *  앞 주소는 남기고(엔진) 동·호만 가려(사본 손질) "… 자양로 117 (자양동, 광진아파트) ●●●● ●●●●●" 가 되었다.
 *  같은 문서의 글 파일 사본·외부 규칙은 한 주소를 한 걸림으로 보아 통째로 가린다 (r97 3회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const BASE = '서울특별시 광진구 자양로 117 (자양동, 광진아파트)';
const DOC = `# 안내\n\n관리사무소: ${BASE}\n\n신청인 주소: ${BASE} 101동 1004호\n`;

describe('남길 글과 괄호 뒤 상세주소 (한 주소 = 한 곳)', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });
  const read = async (path: string) => { const r = await parse(readFileSync(path)); if (!r.success) throw new Error(r.error); return r.markdown; };

  it('기본 주소만 남길 글이면 동·호가 이어진 주소는 통째로 가린다 (한글·글 파일이 같다)', async () => {
    for (const ext of ['hwpx', 'md'] as const) {
      const src = join(env.work, `남길 기본 주소.${ext}`);
      writeFileSync(src, ext === 'md' ? DOC : Buffer.from(await markdownToHwpx(DOC)));
      const dry = await call('redact', { path: src, rules: ['address'], keep: [BASE], dry_run: true });
      const r = await call('redact', { path: src, rules: ['address'], keep: [BASE] });
      const out = ext === 'md' ? readFileSync(r.output_path, 'utf8') : await read(r.output_path);
      // 남길 글 그대로인 자리는 남고, 동·호가 이어진 다른 주소는 앞부분까지 가린다
      expect(out, ext).toContain(`관리사무소: ${BASE}`);
      expect(out, ext).toMatch(/신청인 주소: 서울특별시 광진구 ●●● ●●● \(●●●, ●●●●●\) ●●●● ●●●●●/);
      expect([dry.total, dry.kept, r.total, r.kept, r.residual], ext).toEqual([1, 1, 1, 1, 0]);
      if (ext !== 'hwpx') continue;
      // 첫 쪽 글도 같다: 남길 글 그대로인 줄은 남고 동·호가 이어진 줄만 가린다
      const preview = await (await JSZip.loadAsync(readFileSync(r.output_path))).file(/^Preview\/PrvText\.txt$/i)[0]?.async('string');
      expect(preview).toContain(`관리사무소: ${BASE}`);
      expect(preview).not.toContain('1004호');
      expect(preview).not.toContain(`신청인 주소: ${BASE}`);
    }
  }, 90_000);

  it('동·호까지 남길 글이면 그 주소를 통째로 남긴다', async () => {
    const src = join(env.work, '남길 전체 주소.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx(`${DOC}\n대리인 주소: 가온시 한빛로 123, 202동 303호\n`)));
    const r = await call('redact', { path: src, rules: ['address'], keep: [`${BASE} 101동 1004호`] });
    const out = await read(r.output_path);
    expect(out).toContain(`신청인 주소: ${BASE} 101동 1004호`);
    expect(out).not.toContain('한빛로');
  }, 60_000);
});

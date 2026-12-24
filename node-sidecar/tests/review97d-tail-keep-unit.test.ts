/** 괄호 뒤 상세주소(r97)와 남길 글 — 남길 글이 동·호까지 적은 긴 주소이면, 한글 문서 가리기의 사본 손질이 다른 주소의 괄호 뒤 동·호를
 *  "남길 글 안에 낱말째 든 글"로 보아 남겼다: 같은 곳을 괄호 참고항목과 함께 적은 주소는 "… ●●● ●●● (●●●, ●●●●●) 101동 1004호" 로
 *  반만 가려지고, 동·호가 같은 다른 단지 사람의 동·호도 남았다. 글 파일 사본은 통째로 가린다 (r97 4회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const KEEP = '가온시 한빛로 123, 202동 303호';
const DOC = [
  '# 안내', '',
  `기관 주소: ${KEEP}`, '',
  '신청인 주소: 가온시 한빛로 123 (중앙동, 한빛아파트) 202동 303호', '',
  '대리인 주소: 가온시 시청로 12 (중앙동, 가온아파트) 202동 303호', '',
  '| 세대주 | 가온시 시청로 12 (중앙동, 가온아파트)<br>202동 303호 |', '| --- | --- |', '',
].join('\n');

describe('남길 글 안의 동·호와 다른 주소의 상세주소', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });
  const read = async (path: string) => { const r = await parse(readFileSync(path)); if (!r.success) throw new Error(r.error); return r.markdown; };

  it('남길 글과 같은 주소만 남고, 다른 주소는 동·호까지 가린다 (한글·글 파일이 같다)', async () => {
    for (const ext of ['hwpx', 'md'] as const) {
      const src = join(env.work, `남길 긴 주소.${ext}`);
      writeFileSync(src, ext === 'md' ? DOC : Buffer.from(await markdownToHwpx(DOC)));
      const dry = await call('redact', { path: src, rules: ['address'], keep: [KEEP], dry_run: true });
      const r = await call('redact', { path: src, rules: ['address'], keep: [KEEP] });
      const out = ext === 'md' ? readFileSync(r.output_path, 'utf8') : await read(r.output_path);
      expect(out, ext).toContain(`기관 주소: ${KEEP}`);
      expect(out.split(KEEP).join('').includes('303호'), ext).toBe(false);
      expect(out, ext).not.toContain('시청로');
      expect([dry.total, r.total, r.residual], ext).toEqual([3, 3, 0]);
    }
  }, 90_000);

  it('동·호만 남길 글로 적어도 주소는 통째로 가린다 (한글·글 파일이 같다)', async () => {
    // 엔진(kordoc 4.26.11)은 괄호 뒤 동·호까지 한 주소로 보아 남길 글과 견준다: 동·호만 같은 다른 집의 주소를 반만 가리지 않는다
    for (const ext of ['hwpx', 'md'] as const) {
      const src = join(env.work, `남길 동호.${ext}`);
      writeFileSync(src, ext === 'md' ? DOC : Buffer.from(await markdownToHwpx(DOC)));
      const r = await call('redact', { path: src, rules: ['address'], keep: ['202동 303호'] });
      const out = ext === 'md' ? readFileSync(r.output_path, 'utf8') : await read(r.output_path);
      for (const s of ['시청로', '한빛로', '303호']) expect(out, `${ext} ${s}`).not.toContain(s);
      expect(r.residual, ext).toBe(0);
    }
  }, 60_000);
});

/** 남길 글을 엔진(kordoc CLI redact --keep)에 넘긴다: 1만 5천 줄 명부에서 가린 사본을 다시 읽고 되살려 패치하느라 CLI 를 세 번 더 띄웠다.
 *  옛 kordoc(--keep 을 모름)이면 예전처럼 가린 사본에서 되살린다 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { markdownToHwpx } from 'kordoc';
import { setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn() }));
// 같은 판의 라이브러리가 남길 글 비교를 내보내면 CLI 도 --keep 을 안다고 본다
vi.mock('kordoc', async (orig) => ({ redactKeepMatcher: () => undefined, ...(await orig<typeof import('kordoc')>()) }));
const seen = vi.hoisted(() => ({ cli: [] as string[][], reject: false }));
// 새 엔진 흉내: --keep 을 받으면 옛 CLI 로 가리고 남긴 곳 수를 보고에 싣는다. reject 면 옛 CLI 처럼 모르는 옵션으로 끝난다
vi.mock('../src/core/kordoc-cli.js', async (orig) => {
  const m = await orig<typeof import('../src/core/kordoc-cli.js')>();
  return { ...m, runKordocCli: async (args: string[], opts?: Parameters<typeof m.runKordocCli>[1]) => {
    seen.cli.push(args);
    const keeps = args.filter((a) => a.startsWith('--keep='));
    if (args[0] !== 'redact' || !keeps.length) return m.runKordocCli(args, opts);
    if (seen.reject) return { code: 1, stdout: '', stderr: `error: unknown option '${keeps[0]}'\n` };
    const r = await m.runKordocCli(args.filter((a) => !a.startsWith('--keep=')), opts);
    return { ...r, stdout: JSON.stringify({ ...JSON.parse(r.stdout), kept: 1 }) };
  } };
});

const roster = ['# 참석자 명부', '', '| 번호 | 성명 | 연락처 |', '| --- | --- | --- |',
  ...Array.from({ length: 20 }, (_, i) => `| ${i + 1} | 김가온${i} | 010-1234-${String(1000 + i)} |`), '', '담당: 02-450-1234'].join('\n');

async function write(work: string): Promise<string> {
  const path = join(work, '명부.hwpx');
  writeFileSync(path, Buffer.from(await markdownToHwpx(roster)));
  seen.cli = [];
  return path;
}

describe('남길 글을 엔진에 넘긴다', () => {
  it('엔진이 --keep 을 받으면 가린 사본을 다시 읽거나 패치하지 않고 엔진이 센 남긴 곳 수를 쓴다', async () => {
    const { work } = setupEnv();
    const path = await write(work);
    const { redact } = await import('../src/core/redact/index.js');
    const r = await redact({ path, rules: ['phone', 'name'], keep: ['02-450-1234'] });
    expect(seen.cli[0]).toContain('--keep=02-450-1234');
    // 원본 읽기(사본 이름 가리기용) 말고는 CLI 를 더 띄우지 않는다: 사본 읽기·patch 없음
    expect(seen.cli.map((a) => a[0])).toEqual(['redact', path]);
    expect(r.kept).toBe(1);
    expect(r.output_path).toMatch(/_가림\.hwpx$/);
  }, 60_000);

  it('옛 엔진이 --keep 을 모르면 --keep 없이 다시 가리고 예전처럼 사본에서 되살린다', async () => {
    const { work } = setupEnv();
    const path = await write(work);
    const { redact } = await import('../src/core/redact/index.js');
    seen.reject = true;
    try {
      const r = await redact({ path, rules: ['phone', 'name'], keep: ['02-450-1234'] });
      expect(seen.cli[0]).toContain('--keep=02-450-1234');
      expect(seen.cli[1]).not.toContain('--keep=02-450-1234');
      expect(seen.cli.map((a) => a[0])).toContain('patch');
      expect(r.kept).toBe(1);
      const back = await (await import('kordoc')).parse(readFileSync(r.output_path!));
      expect(back.success && back.markdown).toContain('02-450-1234');
      expect(back.success && back.markdown).not.toContain('010-1234-1000');
      // 한 번 거절되면 그 엔진에서는 다시 묻지 않는다
      seen.cli = [];
      await redact({ path, rules: ['phone', 'name'], keep: ['02-450-1234'] });
      expect(seen.cli[0]).not.toContain('--keep=02-450-1234');
    } finally {
      seen.reject = false;
    }
  }, 60_000);
});

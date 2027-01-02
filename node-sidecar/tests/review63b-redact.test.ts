/** 63차 남은 것: 한글 가리기의 손질 단계가 원본을 두 번(서식 그대로·기본), 가린 사본을 한 번 더 읽던 것.
 *  1만 5천 줄 명부에서 손질만 5초 남짓(엔진 CLI 6초 뒤), 엔진 RSS 1,657MB 였다 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { markdownToHwpx } from 'kordoc';
import { setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn() }));
// kordoc parse 를 몇 번 부르는지(원본 바이트를 몇 번 읽는지) 센다
const seen = vi.hoisted(() => ({ bytes: null as Buffer | null, path: '', original: 0, all: 0, cli: [] as string[][], failRead: false, shiftRead: false }));
// 이 파일은 kordoc 이 redact --keep 을 모르는 예전 길(가린 뒤 되살리기 패치)의 읽기 수를 본다.
// 새 kordoc(4.25.83~)은 redactKeepMatcher 를 내보내 --keep 길로 가므로 가짜 모듈에서 빼 예전 길로 고정한다
// (--keep 길은 redact-engine-keep 시험이 본다)
vi.mock('kordoc', async (orig) => {
  const { redactKeepMatcher: _keep, ...m } = (await orig<typeof import('kordoc')>()) as typeof import('kordoc') & { redactKeepMatcher?: unknown };
  return { ...m, parse: (buf: Buffer, opts?: Parameters<typeof m.parse>[1]) => {
    seen.all++;
    if (seen.bytes && Buffer.compare(Buffer.from(buf), seen.bytes) === 0) seen.original++;
    return m.parse(buf, opts);
  } };
});
// kordoc CLI 로 원본을 읽는 것도 원본 읽기로 센다 (가리기 명령은 빼고)
vi.mock('../src/core/kordoc-cli.js', async (orig) => {
  const m = await orig<typeof import('../src/core/kordoc-cli.js')>();
  return { ...m, runKordocCli: (args: string[], opts?: Parameters<typeof m.runKordocCli>[1]) => {
    seen.cli.push(args);
    if (args[0] === seen.path) {
      seen.original++;
      // 읽기가 실패한 때를 흉내 낸다
      if (seen.failRead) return Promise.resolve({ code: 1, stdout: '', stderr: '오류' });
      // 기본 출력과 글 자리가 어긋난 글(틀 표 문서처럼)을 흉내 낸다
      if (seen.shiftRead) return m.runKordocCli(args, opts).then((r) => ({ ...r, stdout: `| 틀 |\n${r.stdout}` }));
    }
    return m.runKordocCli(args, opts);
  } };
});

const roster = (n: number, tail: string[] = []) => ['# 참석자 명부', '', '| 번호 | 성명 | 연락처 | 주소 |', '| --- | --- | --- | --- |',
  ...Array.from({ length: n }, (_, i) => `| ${i + 1} | 김가온${i} | 010-1234-${String(1000 + i)} | 서울특별시 광진구 자양로 ${i + 1} |`), ...tail].join('\n');

async function write(work: string, name: string, md: string): Promise<string> {
  const path = join(work, name);
  writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
  seen.bytes = readFileSync(path);
  seen.path = path;
  seen.original = 0;
  seen.all = 0;
  seen.cli = [];
  return path;
}

describe('63차 남은 것: 한글 가리기 손질의 읽기 수', () => {
  it('남길 것을 줘도 원본은 한 번만 읽고, 놓친 주소가 없으면 가린 사본을 다시 읽지 않는다', async () => {
    const { work } = setupEnv();
    const path = await write(work, '명부.hwpx', roster(40));
    const { redact } = await import('../src/core/redact/index.js');
    const r = await redact({ path, rules: ['phone', 'name', 'address'], keep: ['02-450-1234'] });
    // 예전: 원본 서식 그대로·기본 두 번 + 사본 서식 그대로 한 번 (모두 엔진 작업자에서 parse)
    expect(seen.original).toBe(1);
    expect(seen.all).toBe(0);
    // CLI 는 가리기와 원본 읽기 둘뿐 (사본을 다시 읽지 않는다)
    expect(seen.cli.map((a) => a[0])).toEqual(['redact', path]);
    expect(r.output_path).toMatch(/_가림\.hwpx$/);
    expect(r.hits.find((h) => h.rule === 'phone')?.count).toBe(40);
    expect(r.hits.find((h) => h.rule === 'address')?.count).toBe(40);
    const back = await (await import('kordoc')).parse(readFileSync(r.output_path!));
    expect(back.success && back.markdown).not.toContain('010-1234-1000');
    expect(back.success && back.markdown).not.toContain('자양로 1 ');
  }, 60_000);

  it('남길 글이 문서에 있으면 되살리고 건수도 예전과 같다', async () => {
    const { work } = setupEnv();
    const path = await write(work, '명부.hwpx', roster(40, ['', '담당: 02-450-1234']));
    const { redact } = await import('../src/core/redact/index.js');
    const r = await redact({ path, rules: ['phone', 'name', 'address'], keep: ['02-450-1234'] });
    expect(seen.original).toBe(1);
    // 가린 사본 읽기·되살리기 패치도 엔진 밖 CLI 자식에서 (엔진 안 parse 0번). 되살린 뒤 주소는 사본을 다시 읽어 찾는다
    expect(seen.all).toBe(0);
    const copy = expect.stringMatching(/work\.hwpx$/);
    expect(seen.cli.map((a) => a[0])).toEqual(['redact', path, copy, 'patch', copy]);
    expect(r.kept).toBe(1);
    expect(r.total).toBe(120); // 전화 40·주소 40·이름 40 (kordoc 4.26.45 부터 "김가온0" 처럼 번호를 단 이름도)
    const back = await (await import('kordoc')).parse(readFileSync(r.output_path!));
    expect(back.success && back.markdown).toContain('02-450-1234');
    expect(back.success && back.markdown).not.toContain('010-1234-1000');
  }, 60_000);

  it('CLI 로 원본을 못 읽으면 손질이 예전처럼 읽고 결과는 같다', async () => {
    const { work } = setupEnv();
    const path = await write(work, '명부.hwpx', roster(40, ['', '담당: 02-450-1234']));
    const { redact } = await import('../src/core/redact/index.js');
    seen.failRead = true;
    try {
      const r = await redact({ path, rules: ['phone', 'name', 'address'], keep: ['02-450-1234'] });
      // CLI 읽기 2번(미리 읽기·손질, 둘 다 실패) + 작업자 parse 1번(기본 출력과 같아 한 번만)
      expect(seen.original).toBe(3);
      expect(r.kept).toBe(1);
      expect(r.total).toBe(120);
    } finally {
      seen.failRead = false;
    }
  }, 60_000);

  it('CLI 로 읽은 글이 기본 출력과 자리가 어긋나면 서식 그대로 읽은 글로만 쓰고, 기본 출력은 따로 읽는다', async () => {
    const { work } = setupEnv();
    const path = await write(work, '명부.hwpx', roster(40, ['', '담당: 02-450-1234']));
    const { redact } = await import('../src/core/redact/index.js');
    seen.shiftRead = true;
    try {
      const r = await redact({ path, rules: ['phone', 'name', 'address'], keep: ['02-450-1234'] });
      // CLI 로 서식 그대로 1번 + 작업자에서 기본 출력 1번
      expect(seen.original).toBe(2);
      expect(r.kept).toBe(1);
      expect(r.total).toBe(120);
      const back = await (await import('kordoc')).parse(readFileSync(r.output_path!));
      expect(back.success && back.markdown).toContain('02-450-1234');
    } finally {
      seen.shiftRead = false;
    }
  }, 60_000);

  it('엔진 규칙이 놓친 주소는 원본에서 먼저 찾고, 찾으면 사본을 읽어 마저 가린다', async () => {
    const { work } = setupEnv();
    const path = await write(work, '방문.hwpx', '# 방문 안내\n\n문의: 010-2345-6789\n\n오실 곳: 가온시 한빛로 123, 101동 1004호\n');
    const { redact } = await import('../src/core/redact/index.js');
    const r = await redact({ path, rules: ['phone', 'address'] });
    expect(r.total).toBe(2);
    expect(r.residual).toBe(0);
    const back = await (await import('kordoc')).parse(readFileSync(r.output_path!));
    expect(back.success && back.markdown).not.toContain('한빛로');
    expect(back.success && back.markdown).not.toContain('2345-6789');
  }, 60_000);
});

describe('sameView: 서식 그대로 읽은 글이 엔진이 본 기본 출력과 같은가', () => {
  it('걸린 자리마다 안 가린 글자가 맞으면 같다, 하나라도 어긋나면 다르다', async () => {
    const { sameView, overlayMarks } = await import('../src/core/redact/index.js');
    const text = '전화 010-1234-5678 와 김가온';
    const marks = [{ index: 3, length: 13, masked: '010-●●●●-5678' }, { index: 19, length: 3, masked: '김●●' }];
    expect(sameView(text, marks, '●')).toBe(true);
    expect(overlayMarks(text, marks, '●')).toBe('전화 010-●●●●-5678 와 김●●');
    // 틀 표를 글로 푼 기본 출력은 자리가 밀린다
    expect(sameView(`| 전화 | ${text.slice(3)} |`, marks, '●')).toBe(false);
    expect(sameView(text, [{ index: 20, length: 3, masked: '김●●' }], '●')).toBe(false);
    expect(sameView(text, [{ index: 25, length: 3, masked: '김●●' }], '●')).toBe(false);
    // 엔진이 걸린 곳을 못 찾았으면 맞춰 볼 것이 없다 → 기본 출력을 따로 읽는다
    expect(sameView(text, [], '●')).toBe(false);
  });
});

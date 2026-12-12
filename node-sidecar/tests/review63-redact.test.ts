import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { markdownToHwpx } from 'kordoc';
import { sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn() }));
// kordoc parse 가 원본 바이트를 몇 번 읽는지 센다
const seen = vi.hoisted(() => ({ bytes: null as Buffer | null, parses: 0, jobs: [] as string[] }));
vi.mock('kordoc', async (orig) => {
  const m = await orig<typeof import('kordoc')>();
  return { ...m, parse: (buf: Buffer, opts?: Parameters<typeof m.parse>[1]) => {
    if (seen.bytes && Buffer.compare(Buffer.from(buf), seen.bytes) === 0) seen.parses++;
    return m.parse(buf, opts);
  } };
});
vi.mock('../src/infra/worker.js', async (orig) => {
  const m = await orig<typeof import('../src/infra/worker.js')>();
  return { ...m, runJob: (kind: string, data: unknown, opts: Parameters<typeof m.runJob>[2]) => { seen.jobs.push(kind); return m.runJob(kind, data, opts); } };
});

describe('63차 한글 가리기: 사본 손질은 작업자에서, 원본은 한 번씩만 읽기', () => {
  it('남길 것·주소·이름을 함께 가려도 원본 읽기는 서식 그대로·기본 한 번씩이다', async () => {
    const { work } = setupEnv();
    const rows = Array.from({ length: 20 }, (_, i) => `| ${i + 1} | 김가온${i} | 010-1234-${String(1000 + i)} | 서울특별시 광진구 자양로 ${i + 1} |`);
    const md = ['# 참석자 명부', '', '신청인 홍길동 문의: 02-450-1234', '', '| 번호 | 성명 | 연락처 | 주소 |', '| --- | --- | --- | --- |', ...rows].join('\n');
    const path = join(work, '홍길동_명부.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
    seen.bytes = readFileSync(path);
    const { redact } = await import('../src/core/redact/index.js');
    const r = await redact({ path, rules: ['phone', 'name', 'address'], keep: ['02-450-1234'] });
    expect(seen.jobs).toContain('redact-finish');
    // 예전: 서식 그대로·기본 읽기에 사본 이름 고치기의 읽기까지 원본 세 번
    expect(seen.parses).toBeLessThanOrEqual(2);
    expect(r.output_path).toMatch(/_가림\.hwpx$/);
    expect(r.kept).toBe(1);
    expect(r.hits.find((h) => h.rule === 'address')?.count).toBeGreaterThanOrEqual(20);
    expect(r).not.toHaveProperty('plain');
    const back = await (await import('kordoc')).parse(readFileSync(r.output_path!));
    expect(back.success && back.markdown).toContain('02-450-1234');
    expect(back.success && back.markdown).not.toContain('010-1234-1000');
  }, 60_000);

  it('첫 쪽 미리보기 글에 같은 번호가 다시 나와도 두 번 세지 않는다 (30줄 명부 전화 56건)', async () => {
    const { work } = setupEnv();
    const rows = Array.from({ length: 30 }, (_, i) => `| ${i + 1} | 010-${String(1000 + i)}-${String(i).padStart(4, '0')} |`);
    const path = join(work, '명부.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx(['# 명부', '', '| 번호 | 연락처 |', '| --- | --- |', ...rows].join('\n'))));
    const { redact } = await import('../src/core/redact/index.js');
    const r = await redact({ path, rules: ['phone'] });
    expect(r.hits.find((h) => h.rule === 'phone')?.count).toBe(30);
    expect(r.total).toBe(30);
  }, 60_000);

  it('같은 원본을 동시에 가려도 글 사본·PDF 사본이 서로를 덮지 않는다', async () => {
    const { work } = setupEnv();
    const { redact } = await import('../src/core/redact/index.js');
    const txt = join(work, '연락처.txt');
    writeFileSync(txt, Array.from({ length: 200 }, (_, i) => `담당 ${i}: 010-2345-${String(1000 + i)}`).join('\n'));
    const pdfSrc = join(work, '연락처.pdf');
    copyFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.pdf'), pdfSrc);
    for (const path of [txt, pdfSrc]) {
      const rs = await Promise.all([0, 1, 2].map(() => redact({ path, rules: ['phone', 'email'] })));
      const outs = rs.map((r) => r.output_path).filter(Boolean);
      expect(outs.length).toBe(3);
      expect(new Set(outs).size).toBe(3);
    }
  }, 60_000);
});

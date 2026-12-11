/** 60차 리뷰 M4·L5: 합본 PDF(bundle_pdf)
 *  M4: 넣는 파일 합에 상한이 없어 큰 PDF 수십·수백 개를 넣으면 엔진 메모리가 합의 몇 배로 늘었다.
 *      PDF 작업과 같은 500MB(MAX_WORK_BYTES)를 넣기 전에 합으로 보고, 넘으면 나눠 만들라고 안내한다 */

import { describe, it, expect, vi } from 'vitest';
import { truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';

const prog = vi.hoisted(() => [] as Array<{ current: number; total: number; message: string }>);
vi.mock('../src/infra/progress.js', async (orig) => ({
  ...(await orig<typeof import('../src/infra/progress.js')>()),
  sendProgress: vi.fn((p: { current: number; total: number; message: string }) => { prog.push(p); }),
}));

import { bundlePdf } from '../src/core/export/index.js';
import { MAX_WORK_BYTES } from '../src/core/pdf-pages/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r60-bundle-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
const signal = () => new AbortController().signal;

async function pdf(name: string, pages: number): Promise<string> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]).drawText(`page ${i + 1}`, { x: 50, y: 700 });
  const p = join(dir, name);
  writeFileSync(p, await doc.save());
  return p;
}

describe('60차 M4: 합본 PDF 넣는 파일 합 상한', () => {
  it(`넣는 파일 합이 ${MAX_WORK_BYTES / 1048576}MB 를 넘으면 읽기 전에 나눠 만들라고 거절한다`, async () => {
    const small = await pdf('본문.pdf', 1);
    const half = Math.ceil(MAX_WORK_BYTES / 2) + 1024 * 1024;
    // 빈 자리 파일(디스크를 쓰지 않음)로 크기만 늘린다: 둘의 합이 상한을 넘는다
    const big1 = await pdf('붙임1.pdf', 1); truncateSync(big1, half);
    const big2 = await pdf('붙임2.pdf', 1); truncateSync(big2, half);
    const msg = await bundlePdf({ paths: [small, big1, big2], output_path: join(dir, '합본.pdf') }, signal()).then(() => '', (e: Error) => e.message);
    expect(msg).toMatch(/MB/);
    expect(msg).toMatch(/나눠/);
    // 읽기 전에 거절: 파일 넣는 진행 알림이 없다
    expect(prog.filter((p) => /넣는 중/.test(p.message))).toEqual([]);
  });

  it('L5: 파일을 넣기 시작할 때 수는 끝낸 수(i), 끝난 파일 알림만 i+1 (마지막 파일을 넣는 내내 100% 가 아니게)', async () => {
    const paths = [await pdf('p1.pdf', 1), await pdf('p2.pdf', 1), await pdf('p3.pdf', 1)];
    prog.length = 0;
    await bundlePdf({ paths, output_path: join(dir, '진행.pdf') }, signal());
    const starts = prog.filter((p) => /넣는 중/.test(p.message) && !/ · /.test(p.message));
    expect(starts.map((p) => p.current)).toEqual([0, 1, 2]);
    expect(prog.filter((p) => /넣음/.test(p.message)).map((p) => p.current)).toEqual([1, 2, 3]);
    expect(prog.every((p) => p.total === 3)).toBe(true);
  });

  it('상한 안이면 그대로 합친다', async () => {
    const r = await bundlePdf({ paths: [await pdf('a.pdf', 2), await pdf('b.pdf', 3)], output_path: join(dir, '작은 합본.pdf') }, signal());
    expect(r.page_count).toBe(5);
    expect(r.failed).toEqual([]);
  });
});

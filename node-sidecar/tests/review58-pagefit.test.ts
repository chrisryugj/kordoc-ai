/** 58차 리뷰: 쪽 맞춤 다듬기 (못 당길 덩어리 뒤의 넘친 줄·조판 전 거르기·결과 이름 잡기) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { r47Env } from './review47-env.js';

const layouts: number[] = [];
vi.mock('kordoc', async (orig) => {
  const real = await orig<typeof import('kordoc')>();
  return { ...real, renderDocumentToScene: async (...a: Parameters<typeof real.renderDocumentToScene>) => { layouts.push(1); return real.renderDocumentToScene(...a); } };
});
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
/** 쓰기 순간에 결과 이름이 이미 잡혀 있었는지, 쓰기 실패 흉내 */
const writes: Array<{ path: string; claimed: boolean }> = [];
let failWrite = false;
vi.mock('../src/core/files/io.js', async (orig) => {
  const real = await orig<typeof import('../src/core/files/io.js')>();
  return {
    ...real,
    atomicWriteFile: async (path: string, ...rest: [Uint8Array | string, boolean?]) => {
      writes.push({ path, claimed: existsSync(path) });
      if (failWrite) throw new Error('디스크가 가득 찼습니다');
      return real.atomicWriteFile(path, ...rest);
    },
  };
});

import { fitBytes, pageFit, scanBytes } from '../src/core/page-fit/index.js';

let env: ReturnType<typeof r47Env>;
beforeAll(() => { env = r47Env('pagefit58'); });

const LINE = '가온시는 문서 업무 시간을 줄이려고 표준 서식과 자동 취합을 함께 도입하며 담당자 교육을 병행한다.';

/** 덩어리마다 줄 수(lens), 덩어리 사이는 쪽 나누기 */
async function blocks(lens: number[]): Promise<Uint8Array> {
  const md = lens.flatMap((n) => Array.from({ length: n }, (_, i) => `${i + 1}) ${LINE}`)).join('\n\n');
  const zip = await JSZip.loadAsync(await markdownToHwpx(md));
  let sec = await zip.file('Contents/section0.xml')!.async('string');
  let k = 0;
  sec = sec.replace(/<hp:p\b([^>]*)>(?=<hp:run[^>]*><hp:t>1\))/g, (m, a) => (k++ === 0 ? m : `<hp:p${a.replace(/\spageBreak="0"/, '')} pageBreak="1">`));
  zip.file('Contents/section0.xml', sec);
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
}

describe('못 당길 덩어리 뒤의 넘친 줄', () => {
  it('못 당길 덩어리 25개(47줄) 뒤 당길 수 있는 덩어리 3개(44줄): 뒤 셋을 당긴다', async () => {
    const r = await fitBytes(await blocks([...Array(25).fill(47), 44, 44, 44]));
    expect(r.result.changes.filter((c) => c.kind === 'spill').length).toBe(3);
    expect(r.bytes).toBeDefined();
  }, 300_000);
  it('못 당길 덩어리는 한 번에 재 본다: 덩어리 수만큼 조판하지 않는다', async () => {
    const b = await blocks(Array(30).fill(47));
    layouts.length = 0;
    const r = await fitBytes(b);
    expect(r.result.changes).toEqual([]);
    // 시작 두 번 + 한꺼번에 한 번 (+ 제목 뒤 다시 보기 한 번)
    expect(layouts.length).toBeLessThanOrEqual(5);
    expect(r.result.notes.join(' ')).not.toMatch(/이번에 보지 않았습니다/);
    expect(r.result.notes[0]).toMatch(/줄이면 쪽이 줄어듭니다/);
  }, 300_000);
});

/** 표 하나(칸 cols 개)의 줄을 rows 개로 늘린 문서 (줄을 글로 복제: 조판하지 않으니 줄 수 표기는 맞추지 않는다) */
async function bigTable(rows: number, cols: number): Promise<Uint8Array> {
  const head = `| ${Array.from({ length: cols }, (_, i) => `칸${i + 1}`).join(' | ')} |`;
  const md = `${head}\n|${'---|'.repeat(cols)}\n|${' |'.repeat(cols)}`;
  const zip = await JSZip.loadAsync(await markdownToHwpx(md));
  const sec = await zip.file('Contents/section0.xml')!.async('string');
  const trs = [...sec.matchAll(/<hp:tr\b[\s\S]*?<\/hp:tr>/g)];
  const last = trs[trs.length - 1];
  zip.file('Contents/section0.xml', sec.slice(0, last.index!) + last[0].repeat(rows) + sec.slice(last.index! + last[0].length));
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
}

describe('조판 전에 거르기', () => {
  it('빈 표 칸이 상한을 넘는 문서는 조판 없이 거른다 (글자 수로는 못 거름)', async () => {
    const b = await bigTable(7_000, 8);
    layouts.length = 0;
    const r = await scanBytes(b);
    expect(layouts.length).toBe(0);
    expect(r.unsure).toBe('문단·표 칸이 너무 많아 보지 않았습니다');
    await expect(fitBytes(b)).rejects.toThrow(/표 칸이 .*넘어 쪽 다듬기를 하지 않았습니다.*한글에서/);
    expect(layouts.length).toBe(0);
  }, 120_000);
  it('쪽 나누기가 200개를 넘는 문서는 조판 없이 "길어 보지 않았습니다"', async () => {
    const md = Array.from({ length: 260 }, (_, i) => String(i % 10)).join('\n\n');
    const zip = await JSZip.loadAsync(await markdownToHwpx(md));
    let sec = await zip.file('Contents/section0.xml')!.async('string');
    let k = 0;
    sec = sec.replace(/<hp:p\b([^>]*)>/g, (m, a) => (k++ === 0 ? m : `<hp:p${a.replace(/\spageBreak="0"/, '')} pageBreak="1">`));
    zip.file('Contents/section0.xml', sec);
    const b = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
    layouts.length = 0;
    const r = await scanBytes(b);
    expect(r.unsure).toBe('문서가 길어 보지 않았습니다');
    expect(layouts.length).toBe(0);
  }, 120_000);
  it('상한 아래 표 문서는 그대로 점검한다', async () => {
    layouts.length = 0;
    const r = await scanBytes(await bigTable(200, 8));
    expect(r.unsure).toBeUndefined();
    expect(layouts.length).toBeGreaterThan(0);
  }, 120_000);
});

describe('결과 이름', () => {
  it('쓰기 전에 결과 이름을 잡아 두고, 쓰기가 실패하면 잡아 둔 빈 파일을 지운다', async () => {
    const src = join(env.work, '이름잡기.hwpx');
    writeFileSync(src, await blocks([44]));
    writes.length = 0;
    const r = await pageFit({ path: src });
    expect(r.output_path).toBeDefined();
    // 사본을 쓴 뒤 앱이 쓴 판 표(editor-written.json)도 쓴다: 사본 쓰기만 본다
    expect(writes.filter((w) => w.path === r.output_path)).toEqual([{ path: r.output_path, claimed: true }]);
    expect(statSync(r.output_path!).size).toBeGreaterThan(0);

    const src2 = join(env.work, '쓰기실패.hwpx');
    writeFileSync(src2, await blocks([44]));
    failWrite = true;
    try {
      await expect(pageFit({ path: src2 })).rejects.toThrow(/디스크/);
    } finally {
      failWrite = false;
    }
    expect(readdirSync(env.out).filter((n) => n.startsWith('쓰기실패'))).toEqual([]);
  }, 300_000);
});

/** 53차 리뷰 남은 것: 서식 채우기(template_fill)·명부로 여러 장 만들기가 이름을 잡은 뒤 쓰기가 실패하면
 *  잡아 둔 0바이트 결과가 폴더에 남았다(변환·서식대로 새로 쓰기는 지우는데 이 둘은 안 지웠다) */

import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';

// 결과 폴더 안 쓰기만 반쯤 쓰고 끊는다(쓰다 꺼짐·공간 부족)
const io = vi.hoisted(() => ({ failIn: '' }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  const writeFile = async (path: Parameters<typeof real.writeFile>[0], data: string | Uint8Array, opts?: Parameters<typeof real.writeFile>[2]) => {
    if (io.failIn && String(path).startsWith(io.failIn)) {
      const buf = Buffer.from(data);
      await real.writeFile(path, buf.subarray(0, buf.length >> 1));
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }
    return real.writeFile(path, data, opts);
  };
  return { ...real, writeFile, default: { ...real, writeFile } };
});

import { templateFill, mailMerge } from '../src/core/template/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r53-tplfail-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });
const outDir = (name: string) => { const d = join(dir, name); mkdirSync(d, { recursive: true }); return d; };

async function form(): Promise<string> {
  const p = join(dir, '신청서.hwpx');
  writeFileSync(p, Buffer.from(await markdownToHwpx('# 가온시 신청서\n\n| 성명 | 부서 |\n| --- | --- |\n| | |\n')));
  return p;
}

describe('이름을 잡은 뒤 쓰기가 실패하면 잡아 둔 빈 결과를 지운다', () => {
  it('template_fill', async () => {
    const tpl = await form();
    const out = outDir('fill');
    io.failIn = out;
    try {
      await expect(templateFill({ path: tpl, values: { 성명: '가온이' }, output_path: join(out, '신청서_채움.hwpx') })).rejects.toThrow(/ENOSPC/);
    } finally {
      io.failIn = '';
    }
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);

  it('명부로 여러 장 만들기', async () => {
    const tpl = await form();
    const data = join(dir, '명부.csv');
    writeFileSync(data, '성명,부서\n가온이,민원과\n나래,세무과\n');
    const out = outDir('merge');
    io.failIn = out;
    let r: Awaited<ReturnType<typeof mailMerge>>;
    try {
      r = await mailMerge({ template_path: tpl, data_path: data, output_dir: out, org: false }, new AbortController().signal);
    } finally {
      io.failIn = '';
    }
    expect(r.outputs).toEqual([]);
    expect(r.failed.map((f) => f.error).join(' ')).toMatch(/공간이 부족/);
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);
});

/** 57차 리뷰 M6: 양식 채우기(form_fill: 양식 채우기 도우미·편집 도구·MCP fill_form)는 결과 이름을 claim 으로 먼저 잡은 뒤
 *  원자적 쓰기가 실패하면(공간 부족 등) 잡아 둔 0바이트 "_채움.hwpx" 가 폴더에 남았다. 53차는 template_fill·명부 만들기만 고쳤다 */

import { describe, it, expect, vi } from 'vitest';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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

import { formFill } from '../src/core/fill/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r57-formfill-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });
const SAMPLE = join(__dirname, '..', 'samples', '3-민원서류_정보공개 청구서.hwpx');

function setup(name: string) {
  const tpl = join(dir, `${name}.hwpx`);
  copyFileSync(SAMPLE, tpl);
  const out = join(dir, name);
  mkdirSync(out);
  return { tpl, out };
}

describe('form_fill: 이름을 잡은 뒤 쓰기가 실패하면 잡아 둔 빈 결과를 지운다', () => {
  it('저장 창에서 고른 새 이름(output_path)', async () => {
    const { tpl, out } = setup('새이름');
    io.failIn = out;
    try {
      await expect(formFill({ input_path: tpl, values: { 성명: '가온이' }, output_path: join(out, '청구서_채움.hwpx') })).rejects.toThrow(/ENOSPC|공간/);
    } finally {
      io.failIn = '';
    }
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);

  it('같은 이름이 있어 (2) 를 붙여 잡은 이름도 지우고, 있던 파일은 그대로 둔다', async () => {
    const { tpl, out } = setup('번호');
    writeFileSync(join(out, '청구서_채움.hwpx'), 'old');
    io.failIn = out;
    try {
      await expect(formFill({ input_path: tpl, values: { 성명: '가온이' }, output_path: join(out, '청구서_채움.hwpx') })).rejects.toThrow(/ENOSPC|공간/);
    } finally {
      io.failIn = '';
    }
    expect(readdirSync(out)).toEqual(['청구서_채움.hwpx']);
    expect(readFileSync(join(out, '청구서_채움.hwpx'), 'utf8')).toBe('old');
  }, 60_000);

  it('덮어쓰기를 확인받은 파일은 쓰기가 실패해도 지우지 않는다', async () => {
    const { tpl, out } = setup('덮기');
    writeFileSync(join(out, '청구서_채움.hwpx'), 'old');
    io.failIn = out;
    try {
      await expect(formFill({ input_path: tpl, values: { 성명: '가온이' }, output_path: join(out, '청구서_채움.hwpx'), overwrite: true })).rejects.toThrow(/ENOSPC|공간/);
    } finally {
      io.failIn = '';
    }
    expect(readFileSync(join(out, '청구서_채움.hwpx'), 'utf8')).toBe('old');
  }, 60_000);
});

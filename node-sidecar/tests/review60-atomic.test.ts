/** 60차 리뷰 L7: 가리기(PDF·글 사본)·한글로 바꾸기는 결과를 제자리로 바로 써서(writeFile), 쓰다 엔진이 꺼지면(정전·멈춤 감시)
 *  결과 이름에 반쪽 파일이 남았다. 옆 임시 파일에 다 쓴 뒤 바꿔 넣는다(atomicWriteFile) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// 이 폴더 안 쓰기는 반만 쓰고 끝나지 않는다 (쓰다 엔진이 꺼진 것처럼)
const io = vi.hoisted(() => ({ hangIn: '', hung: 0 }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  const writeFile = async (path: Parameters<typeof real.writeFile>[0], data: string | Uint8Array, opts?: Parameters<typeof real.writeFile>[2]) => {
    if (io.hangIn && String(path).startsWith(io.hangIn)) {
      const buf = Buffer.from(data);
      await real.writeFile(path, buf.subarray(0, buf.length >> 1));
      io.hung++;
      return new Promise<void>(() => {});
    }
    return real.writeFile(path, data, opts);
  };
  return { ...real, writeFile, default: { ...real, writeFile } };
});
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { redact } from '../src/core/redact/index.js';
import { toHwpx } from '../src/core/to-hwpx/index.js';
import { sample, setupEnv } from './doc-helpers.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(50); };

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

/** 결과 이름으로 남은 반쪽 파일 (빈 파일은 이름을 먼저 잡아 둔 자리, 임시 파일은 다음 저장 때 치운다) */
const halfFiles = (dir: string) => readdirSync(dir).filter((n) => !n.endsWith('.tmp') && statSync(join(dir, n)).size > 0);

async function crashWhileWriting(out: string, run: () => Promise<unknown>): Promise<string[]> {
  mkdirSync(out, { recursive: true });
  io.hung = 0;
  io.hangIn = out;
  void run().catch(() => undefined);
  await until(() => io.hung > 0, 60_000);
  io.hangIn = '';
  expect(io.hung).toBeGreaterThan(0);
  return halfFiles(out);
}

describe('60차 L7: 결과를 원자적으로 쓴다', () => {
  it('가리기 글 사본(.md)', async () => {
    const src = join(env.work, '명단.txt');
    writeFileSync(src, '담당자 연락처: 010-2345-6789\n주민등록번호 900101-1234567\n');
    const out = join(env.base, 'red-md');
    expect(await crashWhileWriting(out, () => redact({ path: src, output_dir: out }))).toEqual([]);
  }, 60_000);

  it('가리기 PDF 사본', async () => {
    const src = join(env.work, '공문.pdf');
    copyFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.pdf'), src);
    const out = join(env.base, 'red-pdf');
    expect(await crashWhileWriting(out, () => redact({ path: src, output_dir: out, rules: ['phone', 'email', 'name', 'address'] }))).toEqual([]);
  }, 60_000);

  it('한글로 바꾸기', async () => {
    const src = join(env.work, '메모.txt');
    writeFileSync(src, '체육대회 참가 회신\n참가 인원 12명\n');
    const out = join(env.base, 'to-hwpx');
    expect(await crashWhileWriting(out, () => toHwpx({ path: src, output_dir: out }))).toEqual([]);
  }, 60_000);
});

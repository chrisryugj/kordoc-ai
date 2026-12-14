/** 52차 리뷰: 내장 AI 모델 가져오기(importModel)
 *  M3 동시에 두 번 가져오면 임시 파일 하나를 같이 써 하나는 "찾을 수 없습니다"(ENOENT), 하나를 멈추면 다른 것도 실패
 *  M4 머리 4바이트만 보고 덜 복사된(잘린)·깨진 GGUF 를 받아들임, 추천 목록과 이름이 같아도 크기·검사값을 안 봄
 *  L1 64MB 아래 파일은 멈춰도 모델이 들어감 · L2 남은 공간을 안 봄 */

import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: () => {}, sendToken: () => {} }));
// 남은 공간: 시험마다 정한다 (기본은 넉넉히)
const disk = vi.hoisted(() => ({ free: Number.MAX_SAFE_INTEGER, hold: null as Promise<void> | null }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return { ...real, default: real, statfs: async () => { await disk.hold; return { bavail: Math.floor(disk.free / 4096), bsize: 4096 }; } };
});

import { reload } from '../src/infra/config.js';
import { CATALOG, importModel, llmDir } from '../src/core/ai/models.js';
import { checkGguf, ggufProblem } from '../src/infra/llm/gguf.js';
import { ggufHeader, writeGguf } from './gguf-fixture.js';
import { tempDir } from './tmp-dirs.js';

const base = tempDir('kordoc-r52-models-');
process.env.KORDOC_AI_DATA_DIR = join(base, 'appdata');
reload();
const work = join(base, 'work');
mkdirSync(work, { recursive: true });
const live = () => new AbortController().signal;
/** 앱 모델 폴더에 남은 가져오기 임시 파일 */
const temps = () => (existsSync(llmDir()) ? readdirSync(llmDir()).filter((f) => f.includes('.import-')) : []);

describe('M3 같은 이름을 동시에 가져오기', () => {
  it('하나는 들어가고 하나는 할 일 문장으로 거절된다 (원문 ENOENT·"찾을 수 없습니다" 아님)', async () => {
    const src = join(work, '가온-동시.gguf');
    const size = writeGguf(src, 750_000);
    // 자리를 잡은 가져오기를 남은 공간 보기에서 세워 둔다: 작은 파일이라 그냥 두면 하나가 먼저 끝나 둘째는 "이미 있음"으로 들어간다(느린 CI)
    let release = () => {};
    disk.hold = new Promise((res) => { release = res; });
    const both = [importModel(src, live()), importModel(src, live())];
    await Promise.race(both.map((p) => p.then(() => {}, () => {})));
    disk.hold = null;
    release();
    const r = await Promise.allSettled(both);
    const ok = r.filter((x): x is PromiseFulfilledResult<string> => x.status === 'fulfilled');
    const bad = r.filter((x): x is PromiseRejectedResult => x.status === 'rejected').map((x) => String(x.reason?.message));
    expect(ok.length).toBe(1);
    expect(bad).toEqual([expect.stringMatching(/가져오는 중입니다.*끝나면/)]);
    expect(statSync(ok[0].value).size).toBe(size);
    expect(temps()).toEqual([]);
  });

  it('큰 파일(복사 진행 길) 둘 가운데 뒤의 것을 멈춰도 앞의 것은 끝까지 들어간다', async () => {
    const src = join(work, '가온-큰.gguf');
    const size = writeGguf(src, 17_000_000); // 약 65MB (64MB 넘는 파일은 진행을 알리며 복사한다)
    const a = importModel(src, live());
    // A 가 복사를 시작한(임시 파일이 생긴) 뒤에 B 를 시작해 바로 멈춘다 (어느 쪽이 먼저 자리를 잡는지 정해 둔다)
    for (let i = 0; i < 400 && !temps().length; i++) await new Promise((res) => setTimeout(res, 5));
    const bc = new AbortController();
    const b = importModel(src, bc.signal).then(() => null, (e: Error) => e);
    bc.abort();
    expect(await b).toBeInstanceOf(Error);
    const dest = await a; // 예전: B 가 같은 임시 파일을 지워 A 의 바꿔 넣기가 ENOENT
    expect(statSync(dest).size).toBe(size);
    expect(temps()).toEqual([]);
  }, 60_000);
});

describe('L1 멈춘 가져오기', () => {
  it('64MB 아래 파일도 멈추면 모델이 들어가지 않고 임시 파일도 남지 않는다', async () => {
    const src = join(work, '가온-멈춤.gguf');
    writeGguf(src, 500_000);
    const ac = new AbortController();
    ac.abort();
    await expect(importModel(src, ac.signal)).rejects.toThrow();
    expect(existsSync(join(llmDir(), '가온-멈춤.gguf'))).toBe(false);
    expect(temps()).toEqual([]);
  });
});

describe('M4 덜 복사된·깨진 GGUF', () => {
  it('텐서 자료가 파일 끝을 넘으면(덜 복사됨) 받지 않고 할 일을 알린다', async () => {
    const src = join(work, '가온-잘림.gguf');
    writeGguf(src, 750_000, 1024 * 1024); // 3MB 여야 하는데 1MB 에서 끊김
    await expect(importModel(src, live())).rejects.toThrow(/끝까지 복사되지 않았습니다\(있어야 할 크기 2\.9MB, 지금 1\.0MB\).*다시 복사/);
    expect(existsSync(join(llmDir(), '가온-잘림.gguf'))).toBe(false);
  });

  it('머리가 깨졌으면 손상으로 알린다', async () => {
    const src = join(work, '가온-깨짐.gguf');
    writeFileSync(src, Buffer.concat([Buffer.from('GGUF'), Buffer.from('this is not a real gguf model'), Buffer.alloc(4096)]));
    await expect(importModel(src, live())).rejects.toThrow(/손상되어 읽을 수 없습니다/);
  });

  it('4GB 넘는 모델이 잘렸으면 FAT32 USB 를 짚어 준다', async () => {
    const src = join(work, '가온-fat32.gguf');
    writeFileSync(src, ggufHeader(0, [4096, 268_555])); // 약 4.1GB 자료가 있어야 하는데 머리만
    const c = await checkGguf(src);
    expect(c).toMatchObject({ ok: false, reason: 'truncated' });
    expect(ggufProblem(c)).toMatch(/FAT32 USB는 4GB가 넘는 파일을 담지 못하니 exFAT·NTFS/);
  });

  it('온전한 합성 모델은 그대로 받는다', async () => {
    const src = join(work, '가온-온전.gguf');
    const size = writeGguf(src, 250_000);
    expect(await checkGguf(src)).toEqual({ ok: true });
    expect(statSync(await importModel(src, live())).size).toBe(size);
  });

  it('추천 목록과 이름이 같은데 크기가 다르면 받지 않는다', async () => {
    const src = join(work, CATALOG[0].file);
    writeGguf(src, 250_000);
    await expect(importModel(src, live())).rejects.toThrow(/추천 목록의 .+ 파일\(.+\)과 크기가 다릅니다.*이름을 바꿔/);
    expect(existsSync(join(llmDir(), CATALOG[0].file))).toBe(false);
  });

  it('추천 목록과 이름·크기가 같아도 검사값이 다르면 넣지 않는다 (임시 파일도 지운다)', async () => {
    const src = join(work, '가온-추천.gguf');
    const size = writeGguf(src, 250_000);
    CATALOG.push({ id: 'r52', name: '가온 추천', file: '가온-추천.gguf', size, sha256: '0'.repeat(64), ram_gb: 1, url: 'https://example.invalid/x.gguf', license: 'MIT', description: '' });
    try {
      await expect(importModel(src, live())).rejects.toThrow(/내용이 다릅니다\(검사값 불일치\).*다시 복사/);
      expect(existsSync(join(llmDir(), '가온-추천.gguf'))).toBe(false);
      expect(temps()).toEqual([]);
    } finally {
      CATALOG.pop();
    }
  });
});

describe('L2 남은 공간', () => {
  it('모자라면 복사하기 전에 알린다', async () => {
    const src = join(work, '가온-공간.gguf');
    writeGguf(src, 750_000);
    disk.free = 1024 * 1024;
    try {
      await expect(importModel(src, live())).rejects.toThrow(/디스크 공간이 부족합니다.*공간을 비운 뒤/);
    } finally {
      disk.free = Number.MAX_SAFE_INTEGER;
    }
    expect(existsSync(join(llmDir(), '가온-공간.gguf'))).toBe(false);
    expect(temps()).toEqual([]);
  });
});

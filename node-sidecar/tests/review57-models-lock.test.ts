/** 57차 리뷰 L6: 모델 바꿔 넣기·지우기가 맨 rename·rm 이라 Windows 에서 백신이 막 받은 파일을 잠깐 쥐면 그대로 실패했고,
 *  실패 문장도 문서 저장 안내("한글·엑셀에서 열려 있어…")였다. 잠깐 쉬었다 다시 하고, 끝내 안 되면 모델에 맞는 할 일로 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

/** 다음 바꿔 넣기·지우기(모델 파일만)에 낼 오류 차례 */
const fail = { rename: [] as string[], rm: [] as string[] };
const err = (code: string, syscall: string, path: string) => Object.assign(new Error(`${code}: operation not permitted, ${syscall} '${path}'`), { code, syscall, path });
const model = (p: unknown) => /\.(gguf|onnx)$/i.test(String(p));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return {
    ...real,
    rename: async (a: string, b: string) => {
      const c = model(b) ? fail.rename.shift() : undefined;
      if (c) throw err(c, 'rename', a);
      return real.rename(a, b);
    },
    rm: async (p: string, o?: Parameters<typeof real.rm>[1]) => {
      const c = model(p) ? fail.rm.shift() : undefined;
      if (c) throw err(c, 'unlink', p);
      return real.rm(p, o);
    },
  };
});
vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { deleteModel, downloadHandwritingModel, downloadModel, importModel, llmDir, type CatalogEntry } from '../src/core/ai/models.js';
import { handwritingPath } from '../src/core/ocr/models.js';
import { toUserError } from '../src/core/errors.js';
import { ggufBytes } from './gguf-fixture.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r57-lock-');
process.env.KORDOC_AI_DATA_DIR = dir;
process.env.KORDOC_MODEL_CACHE = join(dir, 'models');

const blob = Buffer.concat([Buffer.from('GGUF'), randomBytes(300 * 1024)]);
const sha = createHash('sha256').update(blob).digest('hex');
let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((_req, res) => { res.writeHead(200, { 'content-length': String(blob.length) }); res.end(blob); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await updateSettings({ privacy: { offline: false } });
});
afterAll(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); });

const entry = (id: string): CatalogEntry => ({ id, name: '시험 모델', file: `${id}.gguf`, size: blob.length, sha256: sha, ram_gb: 1, url: `${base}/${id}.gguf`, license: 'MIT', description: '' });
const signal = () => new AbortController().signal;
/** 화면에 가는 문장 (llm_* 는 toUserError 를 거친다) */
const shown = (e: unknown) => (toUserError(e) as Error).message;

describe('L6 모델 바꿔 넣기·지우기 다시 하기', () => {
  it('받기: 바꿔 넣기가 잠깐 막혀도(EPERM·EBUSY) 다시 해서 넣는다', async () => {
    fail.rename = ['EPERM', 'EBUSY'];
    const p = await downloadModel(entry('lock-a'), signal());
    expect(readFileSync(p).equals(blob)).toBe(true);
  });

  it('받기: 끝내 막히면 모델 문장(한글·엑셀 아님), 받은 파일은 남아 다음 받기가 확인만 하고 넣는다', async () => {
    fail.rename = Array(10).fill('EPERM');
    const e = entry('lock-b');
    const x = await downloadModel(e, signal()).catch((y: unknown) => y);
    expect(shown(x)).toBe('받은 모델을 모델 폴더에 넣지 못했습니다. 백신 검사 등 다른 프로그램이 파일을 쓰고 있을 수 있으니 잠시 뒤 다시 받기를 누르세요. 받은 파일은 남아 있어 확인만 하고 넣습니다.');
    fail.rename = [];
    expect(existsSync(join(llmDir(), `${e.file}.part`))).toBe(true);
    expect(await downloadModel(e, signal())).toBe(join(llmDir(), e.file));
  });

  it('가져오기: 바꿔 넣기가 잠깐 막혀도 넣고, 끝내 막히면 가져오기 문장', async () => {
    const src = join(dir, 'usb');
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'imp-a.gguf'), ggufBytes(100_000));
    writeFileSync(join(src, 'imp-b.gguf'), ggufBytes(100_000));
    fail.rename = ['EBUSY'];
    expect(await importModel(join(src, 'imp-a.gguf'), signal())).toBe(join(llmDir(), 'imp-a.gguf'));
    fail.rename = Array(10).fill('EPERM');
    const x = await importModel(join(src, 'imp-b.gguf'), signal()).catch((y: unknown) => y);
    fail.rename = [];
    expect(shown(x)).toMatch(/^가져온 모델을 모델 폴더에 넣지 못했습니다\..*잠시 뒤 다시 가져오세요\.$/);
  });

  it('손글씨 모델: 바꿔 넣기가 잠깐 막혀도 넣는다', async () => {
    const hw = Buffer.from('가온 손글씨 '.repeat(500));
    server.removeAllListeners('request');
    server.on('request', (_req, res) => { res.writeHead(200, { 'content-length': String(hw.length) }); res.end(hw); });
    fail.rename = ['EPERM'];
    const p = await downloadHandwritingModel(signal(), { url: `${base}/hw.onnx`, sha256: createHash('sha256').update(hw).digest('hex') });
    expect(p).toBe(handwritingPath());
    expect(readFileSync(p).equals(hw)).toBe(true);
  });

  it('지우기: 잠깐 막혀도 다시 해서 지우고, 끝내 막히면 모델 문장', async () => {
    const a = join(llmDir(), 'lock-a.gguf');
    fail.rm = ['EBUSY', 'EPERM'];
    expect(await deleteModel(a)).toBe(true);
    expect(existsSync(a)).toBe(false);
    fail.rm = Array(10).fill('EPERM');
    const x = await deleteModel(join(llmDir(), 'lock-b.gguf')).catch((y: unknown) => y);
    fail.rm = [];
    expect(shown(x)).toBe('모델 파일을 다른 프로그램(백신 검사·내장 AI 등)이 쓰고 있어 지우지 못했습니다. 잠시 뒤 다시 지우고, 계속되면 앱을 다시 켠 뒤 지우세요.');
    expect(shown(x)).not.toMatch(/한글|엑셀/);
  });
});

/** 57차 리뷰: 모델 받기 (가짜 로컬 서버만, 외부 네트워크 없음)
 *  M2 받다 끊기면 영어 원문("aborted")·AI 오류 표의 엉뚱한 안내 대신 받기 할 일 문장 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { CATALOG, catalog, deleteModel, downloadFailure, downloadHandwritingModel, downloadModel, llmDir, sweepHandwritingLeftovers, type CatalogEntry } from '../src/core/ai/models.js';
import { HANDWRITING_REC } from '../src/core/ocr/models.js';
import { RpcRouter } from '../src/rpc/router.js';
import { registerAi } from '../src/rpc/methods/ai.js';
import { tempDir } from './tmp-dirs.js';
import { budget } from './cpu-time.js';

const dir = tempDir('kordoc-r57-models-');
process.env.KORDOC_AI_DATA_DIR = dir;
// 손글씨 모델 캐시도 시험 폴더로 (이 PC 의 실제 캐시에 모델이 있으면 받지 않고 끝난다)
process.env.KORDOC_MODEL_CACHE = join(dir, 'models');

const blob = Buffer.concat([Buffer.from('GGUF'), randomBytes(2 * 1024 * 1024)]);
const sha = createHash('sha256').update(blob).digest('hex');
let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    // 머리와 앞 256KB 만 보내고 소켓을 끊는다 (받다가 회선이 끊긴 것)
    if (req.url?.startsWith('/cut/')) {
      res.writeHead(200, { 'content-length': String(blob.length) });
      res.write(blob.subarray(0, 256 * 1024), () => setTimeout(() => req.socket.destroy(), 50));
      return;
    }
    // 앞 128KB 만 보내고 연결은 연 채 더 보내지 않는다 (멈춘 회선)
    if (req.url?.startsWith('/hang/')) {
      res.writeHead(200, { 'content-length': String(blob.length) });
      res.write(blob.subarray(0, 128 * 1024));
      return;
    }
    // 머리조차 보내지 않는다
    if (req.url?.startsWith('/silent/')) return;
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await updateSettings({ privacy: { offline: false } });
});
afterAll(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); });

const entry = (over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id: 'r57', name: '시험 모델', file: 'r57.gguf', size: blob.length, sha256: sha, ram_gb: 1,
  url: `${base}/cut/r57.gguf`, license: 'MIT', description: '', ...over,
});
const signal = () => new AbortController().signal;
const RESUME = /모델을 받지 못했습니다\. 받는 도중 연결이 끊겼습니다\. 연결을 확인한 뒤 다시 받기를 누르세요\. 받은 데까지는 남아 있어 이어서 받습니다\./;

describe('M2 받기 오류 문장', () => {
  it('받다가 연결이 끊기면 "aborted" 대신 이어 받기 안내, 받은 조각은 남는다', async () => {
    const e = entry();
    const err = await downloadModel(e, signal()).catch((x: Error) => x);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(RESUME);
    expect((err as Error).message).not.toMatch(/aborted/i);
    const part = join(llmDir(), `${e.file}.part`);
    expect(existsSync(part)).toBe(true);
    expect(statSync(part).size).toBeGreaterThan(0);
  });

  it('RPC(llm_download)로 불러도 같은 문장 (AI 오류 표를 거치지 않는다)', async () => {
    const e = entry({ id: 'r57-rpc', file: 'r57-rpc.gguf' });
    CATALOG.push(e);
    try {
      const router = new RpcRouter();
      registerAi(router);
      const r = await router.dispatch('llm_download', { id: e.id }, 1);
      expect(r.error?.message).toMatch(RESUME);
    } finally {
      CATALOG.splice(CATALOG.indexOf(e), 1);
    }
  });

  it('손글씨 모델도 받다 끊기면 한국어 할 일 (조각은 지우므로 이어 받기 말은 없다)', async () => {
    const err = await downloadHandwritingModel(signal(), { url: `${base}/cut/hw.onnx`, sha256: '0'.repeat(64) }).catch((x: Error) => x);
    expect((err as Error).message).toBe('손글씨 모델을 받지 못했습니다. 받는 도중 연결이 끊겼습니다. 연결을 확인한 뒤 다시 받기를 누르세요.');
  });

  it('이름 풀기·시간 초과·기관 TLS 검사 인증서 오류도 받기 문장으로 (AI 서버·짧은 문서 안내가 아니다)', () => {
    const what = { subject: '모델', host: 'huggingface.co', resume: true, elsewhere: '인터넷이 되는 다른 PC에서 받은 .gguf 파일을 "가진 모델 파일 가져오기"로 넣으세요.' };
    const fake = (code: string, message: string) => Object.assign(new Error(message), { code });
    const dns = downloadFailure(fake('ENOTFOUND', 'getaddrinfo ENOTFOUND huggingface.co'), what)!.message;
    expect(dns).toMatch(/^모델을 받지 못했습니다\. 모델 서버\(huggingface\.co\) 주소를 찾지 못했습니다\. 인터넷 연결.*다시 받기를 누르세요\. 받은 데까지는 남아 있어 이어서 받습니다\.$/);
    const slow = downloadFailure(fake('ETIMEDOUT', 'connect ETIMEDOUT 18.0.0.1:443'), what)!.message;
    expect(slow).toMatch(/모델 서버\(huggingface\.co\)가 답하지 않습니다\. 연결을 확인한 뒤 다시 받기를 누르세요/);
    for (const code of ['SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED']) {
      const tls = downloadFailure(fake(code, 'self-signed certificate in certificate chain'), what)!.message;
      expect(tls).toMatch(/기관 보안 장비\(TLS 검사\)가 쓰는 인증서.*huggingface\.co 를 검사 예외로.*가진 모델 파일 가져오기/);
    }
    for (const m of [dns, slow]) expect(m).not.toMatch(/Ollama|짧은 문서|AI 서버/);
    // 네트워크 오류가 아니면 손대지 않는다 (파일 오류는 toUserError 몫)
    expect(downloadFailure(fake('ENOSPC', 'no space left on device'), what)).toBeNull();
    // 화면 문장에 줄표 금지
    for (const m of [dns, slow]) expect(m).not.toMatch(/[—–]/);
  });
});

describe('M3 받기 멈춤 감시', () => {
  const STALL = /모델을 받지 못했습니다\. \d+초 동안 받은 것이 없어 끊었습니다\. 연결을 확인한 뒤 다시 받기를 누르세요\./;

  it('바이트가 오다 멈추면 정한 시간 뒤 끊고 이어 받기를 안내한다 (받은 조각은 남는다)', async () => {
    const e = entry({ id: 'r57-hang', file: 'r57-hang.gguf', url: `${base}/hang/r57.gguf` });
    const t = Date.now();
    const err = await downloadModel(e, signal(), 400).catch((x: Error) => x);
    expect((err as Error).message).toMatch(STALL);
    expect((err as Error).message).toMatch(/받은 데까지는 남아 있어 이어서 받습니다/);
    expect(Date.now() - t).toBeLessThan(budget(4000));
    expect(statSync(join(llmDir(), `${e.file}.part`)).size).toBe(128 * 1024);
  });

  it('응답 머리조차 오지 않아도 끊는다', async () => {
    const e = entry({ id: 'r57-silent', file: 'r57-silent.gguf', url: `${base}/silent/r57.gguf` });
    await expect(downloadModel(e, signal(), 400)).rejects.toThrow(STALL);
  });

  it('바이트가 계속 오면 끊지 않는다 (느려도 받는 중이면 그대로)', async () => {
    const e = entry({ id: 'r57-cut2', file: 'r57-cut2.gguf' });
    // 끊는 서버라 끊김 문장이 나와야 한다: 멈춤 문장이 아님. 멈춤 시간은 넉넉히: 400ms 면 윈도 CI 러너에서 첫 조각이 오기 전에
    // 멈춤으로 끊었다(66차, "0초 동안 받은 것이 없어"). 서버는 첫 조각을 보낸 뒤 50ms 에 끊는다
    await expect(downloadModel(e, signal(), 3000)).rejects.toThrow(RESUME);
  });

  it('손글씨 모델도 멈추면 끊는다', async () => {
    await expect(downloadHandwritingModel(signal(), { url: `${base}/hang/hw.onnx`, sha256: '0'.repeat(64) }, 400))
      .rejects.toThrow(/^손글씨 모델을 받지 못했습니다\. \d+초 동안 받은 것이 없어 끊었습니다\. 연결을 확인한 뒤 다시 받기를 누르세요\.$/);
  });
});

describe('M5 받는 중 조회 · id 로 멈추기 (카드 창에서 시작한 받기를 본창이 보고 멈춘다)', () => {
  it('받는 동안 llm_downloads 에 진행이 보이고, llm_download_stop 으로 멈추면 시작한 쪽은 할 일 문장, 조각은 남는다', async () => {
    const e = entry({ id: 'r57-stop', file: 'r57-stop.gguf', url: `${base}/hang/r57.gguf` });
    CATALOG.push(e);
    try {
      const router = new RpcRouter();
      registerAi(router);
      // 카드 창: 받기 시작
      const started = router.dispatch('llm_download', { id: e.id }, 'card-1');
      const part = join(llmDir(), `${e.file}.part`);
      await partAppears(part);
      // 본창: 받는 중 조회
      const list = await router.dispatch('llm_downloads', {}, 'main-1');
      expect(list.result).toEqual([expect.objectContaining({ id: e.id, total: blob.length })]);
      // 본창: id 로 멈추기
      expect((await router.dispatch('llm_download_stop', { id: e.id }, 'main-2')).result).toBe(true);
      const r = await started;
      expect(r.error?.message).toBe('받기를 멈췄습니다. 다시 받기를 누르면 받은 데까지 이어서 받습니다.');
      expect(statSync(part).size).toBe(128 * 1024);
      expect((await router.dispatch('llm_downloads', {}, 'main-3')).result).toEqual([]);
      expect((await router.dispatch('llm_download_stop', { id: e.id }, 'main-4')).result).toBe(false);
    } finally {
      CATALOG.splice(CATALOG.indexOf(e), 1);
    }
  });
});

/** 받는 중인 받기가 .part 를 만들 때까지 */
const partAppears = async (path: string) => {
  for (let i = 0; i < 100 && !(existsSync(path) && statSync(path).size > 0); i++) await new Promise((r) => setTimeout(r, 20));
};

describe('M4 받다 만 조각 알리기·지우기', () => {
  it('추천 목록이 받다 만 조각의 자리·크기를 알리고, 조각을 지우면 사라진다', async () => {
    const e = entry({ id: 'r57-part', file: 'r57-part.gguf', url: `${base}/hang/r57.gguf` });
    CATALOG.push(e);
    try {
      await expect(downloadModel(e, signal(), 300)).rejects.toThrow();
      const part = join(llmDir(), `${e.file}.part`);
      expect(catalog().find((c) => c.id === e.id)?.part).toEqual({ path: part, size: 128 * 1024 });
      expect(await deleteModel(part)).toBe(true);
      expect(catalog().find((c) => c.id === e.id)?.part).toBeUndefined();
    } finally {
      CATALOG.splice(CATALOG.indexOf(e), 1);
    }
  });

  it('받는 중인 모델의 조각은 지우지 않는다 (멈춘 뒤에는 지운다)', async () => {
    const e = entry({ id: 'r57-busy', file: 'r57-busy.gguf', url: `${base}/hang/r57.gguf` });
    CATALOG.push(e);
    try {
      const ac = new AbortController();
      const run = downloadModel(e, ac.signal, 5000).catch((x: Error) => x);
      const part = join(llmDir(), `${e.file}.part`);
      await partAppears(part);
      await expect(deleteModel(part)).rejects.toThrow('시험 모델 모델을 받는 중이라 지울 수 없습니다. 멈추기를 누른 뒤 지우세요.');
      expect(existsSync(part)).toBe(true);
      ac.abort();
      await run;
      expect(await deleteModel(part)).toBe(true);
    } finally {
      CATALOG.splice(CATALOG.indexOf(e), 1);
    }
  });
});

describe('L7 손글씨 모델 임시 조각 치우기', () => {
  // 없는 프로세스 번호 (pid 상한보다 큼)
  const DEAD = 2 ** 30;
  const ppocr = () => join(dir, 'models', 'ppocr');
  const left = (pid: number) => join(ppocr(), `${HANDWRITING_REC.file}.part-${pid}-ab12cd34`);

  it('엔진을 켤 때: 꺼진 엔진이 남긴 조각만 지우고, 살아 있는 엔진(받는 중)의 조각은 둔다', async () => {
    mkdirSync(ppocr(), { recursive: true });
    writeFileSync(left(DEAD), 'x'.repeat(1000));
    writeFileSync(left(process.pid), 'y');
    writeFileSync(join(ppocr(), 'det.onnx.part-1-zz'), 'z'); // 우리 꼴이 아닌 이름은 그대로
    expect(await sweepHandwritingLeftovers()).toBe(1);
    expect(existsSync(left(DEAD))).toBe(false);
    expect(existsSync(left(process.pid))).toBe(true);
    expect(existsSync(join(ppocr(), 'det.onnx.part-1-zz'))).toBe(true);
  });

  it('다시 받을 때도 먼저 치운다 (받기가 실패해도)', async () => {
    writeFileSync(left(DEAD), 'x'.repeat(1000));
    await expect(downloadHandwritingModel(signal(), { url: `${base}/cut/hw.onnx`, sha256: '0'.repeat(64) })).rejects.toThrow();
    expect(existsSync(left(DEAD))).toBe(false);
  });
});

/** 52차 리뷰 M2: 관문(assertAllowed)·통신 기록을 거치지 않는 바깥 연결. kordoc 은 ocr 을 켜면 손글씨로 보이는 쪽(빈 쪽 포함)에서
 *  손글씨 모델을 huggingface.co 에서 스스로 fetch 했다. 이제 손글씨 모델이 없으면 kordoc 에 받지 않게 맡기고(gatedOcr),
 *  받기는 앱의 받기 길(downloadHandwritingModel: 넘겨주기마다 관문·통신 기록)로 한다. 실제 네트워크는 쓰지 않는다 */

import { describe, it, expect, vi, afterAll, beforeAll } from 'vitest';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: () => {}, sendToken: () => {} }));

import { updateSettings } from '../src/infra/config.js';
import { netLogSnapshot } from '../src/infra/net-guard.js';
import { parseDoc } from '../src/core/converter/index.js';
import { gatedOcr, handwritingPath, HANDWRITING_REC } from '../src/core/ocr/models.js';
import { downloadHandwritingModel } from '../src/core/ai/models.js';
import { modelsStatus } from '../src/core/system/index.js';
import { makePng, setupEnv } from './doc-helpers.js';

const env = setupEnv();
const BASE = ['det.onnx', 'rec_korean.onnx', 'rec_korean.yml'];
/** 동봉 OCR 모델 (레포 models/ppocr, 없으면 kordoc 기본 캐시). 둘 다 없으면 글자 읽기 시험은 건너뛴다 */
const SOURCE = [resolve(__dirname, '..', 'models', 'ppocr'), join(homedir(), '.cache', 'kordoc', 'models', 'ppocr')]
  .find((d) => BASE.every((f) => existsSync(join(d, f))));

// 앱이 쓰는 모델 캐시(앱 데이터 models)에 동봉 모델만 넣는다: seedBundledModels 뒤의 상태 (손글씨 모델 없음)
const cache = join(env.data, 'models');
mkdirSync(join(cache, 'ppocr'), { recursive: true });
if (SOURCE) for (const f of BASE) copyFileSync(join(SOURCE, f), join(cache, 'ppocr', f));
const prev = { cache: process.env.KORDOC_MODEL_CACHE, offline: process.env.KORDOC_OFFLINE };
process.env.KORDOC_MODEL_CACHE = cache;
delete process.env.KORDOC_OFFLINE;

const calls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  return new Response('blocked in test', { status: 404, statusText: 'Not Found' });
}) as typeof fetch;

let server: Server;
let base = '';
let hits = 0;
const model = Buffer.from('가온 손글씨 시험 모델 '.repeat(4000));
beforeAll(async () => {
  server = createServer((req, res) => {
    hits++;
    if (req.url === '/hw.onnx') { res.writeHead(302, { location: '/blob/hw.onnx' }); return res.end(); }
    if (req.url === '/blob/hw.onnx') { res.writeHead(200, { 'content-length': model.length }); return res.end(model); }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  if (prev.cache === undefined) delete process.env.KORDOC_MODEL_CACHE; else process.env.KORDOC_MODEL_CACHE = prev.cache;
  if (prev.offline !== undefined) process.env.KORDOC_OFFLINE = prev.offline;
  await new Promise<void>((r) => server.close(() => r()));
});

describe('글자 읽기의 바깥 연결', () => {
  it.skipIf(!SOURCE)('글자 없는 스캔 그림을 OCR 강제로 읽어도 관문·통신 기록 밖의 연결이 없다 (예전: 손글씨 모델 fetch)', async () => {
    const png = join(env.work, '빈쪽.png');
    writeFileSync(png, await makePng(800, 1100, ''));
    calls.length = 0;
    await parseDoc(png, { ocr: 'force', images: false });
    const logged = new Set(netLogSnapshot().entries.map((e) => e.host));
    expect(calls.filter((u) => !logged.has(new URL(u).hostname))).toEqual([]);
  }, 60_000);

  it('손글씨 모델이 없거나 검사값이 틀리면 kordoc 에 받지 않게(printed) 맡기고, 끈 OCR·자동·AI 읽기·고른 ocrRec 는 그대로', async () => {
    expect(await gatedOcr({ ocr: 'force' })).toEqual({ ocr: 'force', ocrRec: 'printed' });
    expect(await gatedOcr({ ocr: true, ocrLines: true })).toEqual({ ocr: true, ocrLines: true, ocrRec: 'printed' });
    writeFileSync(handwritingPath(), 'not the model'); // 틀린 파일이 있으면 kordoc 이 다시 받으려 한다
    expect(await gatedOcr({ ocr: true })).toEqual({ ocr: true, ocrRec: 'printed' });
    const provider = async () => '';
    for (const o of [{ ocr: false }, {}, { ocr: provider }, { ocr: true, ocrRec: 'printed' as const }]) expect(await gatedOcr(o)).toBe(o);
    expect((await modelsStatus()).handwriting).toEqual({ ready: false, path: handwritingPath(), size_mb: 15 });
  });

  it('kordoc 안의 손글씨 모델 값(파일 이름·주소·검사값)과 같다: kordoc 을 올려 바뀌면 여기서 걸린다', () => {
    const dist = join(dirname(require.resolve('kordoc')), '');
    const text = readdirSync(dist).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(dist, f), 'utf-8')).join('\n');
    const spec = /OCR_HANDWRITING_FALLBACK_REC_MODEL = \{([^}]*)\}/.exec(text)?.[1] ?? '';
    expect(spec).toContain(`filename: "${HANDWRITING_REC.file}"`);
    expect(spec).toContain(`url: "${HANDWRITING_REC.url}"`);
    expect(spec).toContain(`sha256: "${HANDWRITING_REC.sha256}"`);
  });
});

describe('손글씨 모델 받기 (앱의 받기 길)', () => {
  const sha = createHash('sha256').update(model).digest('hex');
  const leftovers = () => readdirSync(dirname(handwritingPath())).filter((f) => f.includes('.part'));

  it('넘겨주기마다 관문을 지나 통신 기록에 남고, 검사값이 맞으면 모델 캐시에 넣는다', async () => {
    const before = netLogSnapshot().entries.filter((e) => e.host === '127.0.0.1').length;
    const p = await downloadHandwritingModel(new AbortController().signal, { url: `${base}/hw.onnx`, sha256: sha });
    expect(p).toBe(handwritingPath());
    expect(readFileSync(p).equals(model)).toBe(true);
    expect(netLogSnapshot().entries.filter((e) => e.host === '127.0.0.1' && e.allowed).length - before).toBe(2); // 처음 주소 + 넘겨받은 주소
    expect(leftovers()).toEqual([]);
  });

  it('검사값이 다르면 넣지 않고 받던 조각도 지운다', async () => {
    writeFileSync(handwritingPath(), 'old');
    await expect(downloadHandwritingModel(new AbortController().signal, { url: `${base}/hw.onnx`, sha256: '0'.repeat(64) }))
      .rejects.toThrow(/손상되었습니다\(검사값 불일치\)\. 다시 받으세요/);
    expect(readFileSync(handwritingPath(), 'utf-8')).toBe('old');
    expect(leftovers()).toEqual([]);
  });

  it('폐쇄망 모드면 연결하지 않고, 파일을 넣을 자리를 알린다', async () => {
    await updateSettings({ privacy: { offline: true } });
    try {
      hits = 0;
      await expect(downloadHandwritingModel(new AbortController().signal, { url: `${base}/hw.onnx`, sha256: sha }))
        .rejects.toThrow(new RegExp(`폐쇄망 모드에서는 손글씨 모델을 받을 수 없습니다.*${HANDWRITING_REC.file}.*복사하세요`));
      expect(hits).toBe(0);
    } finally {
      await updateSettings({ privacy: { offline: false } });
    }
  });
});

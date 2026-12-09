/** 52차 리뷰 법령 인용 점검 (가짜 법제처, 127.0.0.1 만)
 *  L3 법제처 응답이 JSON null 이면 원문 TypeError("Cannot read properties of null")로 끝났다
 *  L4 법제처가 HTTP 200 으로 오류 안내(요청 한도 등)를 주면 "인터넷 연결을 확인"으로 잘못 알리고 까닭을 버렸다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: () => {} }));

import { updateSettings } from '../src/infra/config.js';
import { lawCheck, lawTest } from '../src/core/law/index.js';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r52-law-');
const OC = 'gaon-oc-52';

let mode: 'null' | 'notice' = 'null';
let server: Server;
let BASE = '';
beforeAll(async () => {
  await updateSettings({ privacy: { offline: false }, law: { oc: OC } });
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    if (mode === 'null') return res.end('null');
    // 아이디 오류와 같은 꼴(HTTP 200 + result·msg)인데 다른 까닭. 법제처가 아이디를 되풀이해도 화면·기록에는 싣지 않는다
    res.end(JSON.stringify({ result: '일일 요청 한도를 넘었습니다.', msg: `내일 다시 이용하세요. (OC=${OC})` }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}/DRF/`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const TEXT = '「가온 시험법」 제3조에 따라 처리한다.';

describe('L3 법제처가 JSON null 을 주면', () => {
  it('인용 점검은 원문 TypeError 대신 확인 못 함으로 끝난다', async () => {
    mode = 'null';
    const r = await lawCheck({ text: TEXT }, undefined, { base: BASE });
    expect(r.citations[0].status).toBe('unchecked');
    expect(r.note).toMatch(/다시 확인하세요/);
  });
  it('연결 확인도 한국어 할 일 문장으로 답한다', async () => {
    mode = 'null';
    const r = await lawTest(undefined, { base: BASE });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/^법제처.*다시 시험하세요\.$/) });
  });
});

describe('L4 법제처가 연결은 됐는데 오류 안내를 주면', () => {
  it('인용 점검은 인터넷 탓으로 알리지 않고 법제처가 준 까닭을 알린다 (아이디는 가림)', async () => {
    mode = 'notice';
    const r = await lawCheck({ text: TEXT }, undefined, { base: BASE });
    expect(r.citations[0].status).toBe('unchecked');
    expect(r.note).toBe('법제처가 "일일 요청 한도를 넘었습니다. 내일 다시 이용하세요. (OC=●)"라고 답해 대조하지 못한 인용이 있습니다. 법제처 안내대로 한 뒤 다시 확인하세요.');
    expect(r.checks.skipped.join(' ')).not.toMatch(/연결하지 못한/);
  });
  it('연결 확인도 법제처가 준 까닭과 할 일을 알린다', async () => {
    mode = 'notice';
    const r = await lawTest(undefined, { base: BASE });
    expect(r.error).toBe('법제처가 "일일 요청 한도를 넘었습니다. 내일 다시 이용하세요. (OC=●)"라고 답했습니다. 법제처 안내대로 한 뒤 다시 시험하세요.');
    expect(r.error).not.toContain(OC);
  });
});

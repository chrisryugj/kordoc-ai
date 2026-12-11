/** 61차 법령 점검 (가짜 법제처, 127.0.0.1 만)
 *  M  검색이 한 번 되면 실패 셈이 0 으로 돌아가 조문만 막혀도 법령마다 시간 초과(6개면 6번, 뜻은 2번). 안내도 "이름부터 확인 못 함"으로 틀렸다 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
vi.mock('../src/infra/llm/index.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/llm/index.js')>()), aiConfigured: () => false }));

import { tempDir } from './tmp-dirs.js';
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-law61-');

import { updateSettings } from '../src/infra/config.js';
import { lawCheck } from '../src/core/law/index.js';

const N = 6;
const names = Array.from({ length: N }, (_, i) => `가온 육일 시험${i + 1}법`);
const row = (name: string, i: number, ef: string) => ({ 법령명한글: name, 법령약칭명: '', 법령일련번호: `96${i}002`, 법령ID: `96${i}000`, 현행연혁코드: '현행', 시행일자: ef });

type Mode = 'article-hang' | 'history-hang' | 'ok';
let mode: Mode = 'ok';
const hits = { search: 0, service: 0, eflaw: 0 };
let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '', 'http://x');
    const target = u.searchParams.get('target');
    if (u.pathname.endsWith('lawSearch.do')) {
      if (target === 'eflaw') {
        hits.eflaw++;
        if (mode === 'history-hang') return; // 답하지 않는다
      } else hits.search++;
      const q = u.searchParams.get('query') ?? '';
      const lid = u.searchParams.get('LID');
      const i = lid ? Number(lid.slice(2, 3)) : names.indexOf(q);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ LawSearch: { law: i >= 0 ? [row(names[i], i, '20260601')] : [] } }));
      return;
    }
    hits.service++;
    if (mode === 'article-hang') return;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ 법령: { 조문: { 조문단위: [{ 조문번호: '3', 조문여부: '조문', 조문내용: '제3조(시험) 가온시장은 시험 업무를 처리한다.', 조문제목: '시험' }] } } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/DRF/`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(async () => {
  await updateSettings({ privacy: { offline: false }, law: { oc: 'r61-oc' } });
  hits.search = 0; hits.service = 0; hits.eflaw = 0;
});

let run = 0;
/** 인용 글은 부를 때마다 번호로 바꾼다. 받지 못한 조문은 캐시에 남지 않아 다음 시험에서 다시 묻는다 */
const check = (text: string) => lawCheck({ text, ai: false }, undefined, { base, timeoutMs: 300, today: '2026-12-12' });
const textAll = () => names.map((n) => `「${n}」 제3조에 따라 시험 업무를 처리한다(${++run}).`).join('\n');
const uncheckedOf = (r: Awaited<ReturnType<typeof check>>) => r.citations.filter((c) => c.status === 'unchecked').length;

describe('61차 M: 갈래마다 받지 못함을 세어 두 번이면 멈춘다', () => {
  it('검색은 되고 조문만 막히면 조문은 두 번만 묻고, 안내는 "이름만 확인"', async () => {
    mode = 'article-hang';
    const t0 = Date.now();
    const r = await check(textAll());
    const ms = Date.now() - t0;
    expect(hits.service).toBe(2);
    expect(hits.search).toBe(N);
    // 시간 초과 300ms 두 번 + 요청 간격 150ms·6 = 약 1.5초 (옛 판은 6번 기다려 2.7초 넘게)
    expect(ms).toBeLessThan(N * 300);
    expect(uncheckedOf(r)).toBe(N);
    expect(r.citations.every((c) => c.status === 'unchecked' && /법령 이름은 현행 법령에 있습니다/.test(c.reason ?? ''))).toBe(true);
    expect(r.note).toMatch(/조문을 받지 못해/);
    expect(r.note).not.toMatch(/인터넷 연결을 확인/);
    expect(r.checks?.done).toContain('법령 이름');
    expect(r.checks?.done).not.toContain('조·항·호·목이 현행 법령에 있는지');
    expect(r.checks?.skipped.join(' ')).toMatch(/조문을 받지 못한 인용 6건은 법령 이름만 확인/);
    expect(r.checks?.skipped.join(' ')).not.toMatch(/법령 이름부터 확인하지 못했습니다/);
  });

  it('연혁(그 당시 판)만 막히면 연혁도 두 번만 묻는다', async () => {
    mode = 'history-hang';
    const r = await check(`시행일자 2025. 3. 2.\n${textAll()}`);
    expect(hits.eflaw).toBe(2);
    expect(r.citations.every((c) => c.status === 'ok')).toBe(true);
    expect(uncheckedOf(r)).toBe(0);
    expect(r.checks?.skipped.join(' ')).toMatch(/그 당시 판을 받지 못해/);
  });
});

/** 43차 리뷰: 문서 비교·법령 찾기
 *  각주만 바뀐 문서 · 표지·링크·이스케이프 가짜 변경 · 조 번호 밀림 속도 · 법령 이름 검색어 · 연혁 표 날짜 · 제목 · 점검 안내 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, type IRBlock } from 'kordoc';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
vi.mock('../src/infra/llm/index.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/llm/index.js')>()), aiConfigured: () => false }));

import { tempDir } from './tmp-dirs.js';
const DATA = tempDir('kordoc-law43-');
process.env.KORDOC_AI_DATA_DIR = DATA;

import { updateSettings } from '../src/infra/config.js';
import { diffBlockLists, diffFiles, settleDiff } from '../src/core/comparator/index.js';
import { lawCheck, lawTest } from '../src/core/law/index.js';
import { findCitations } from '../src/core/law/cite.js';
import { documentDate } from '../src/core/law/asof.js';
// @ts-expect-error 시험용 js
import { startFakeDrf } from './law-fake-drf.mjs';
import { budget } from './cpu-time.js';

describe('43차: 문서 비교', () => {
  it('각주만 바뀐 문서도 바뀐 것으로 본다', async () => {
    const md = (fn: string) => `# 가온시 보조금 지원 계획\n\n지원 대상은 관내 소상공인이다.[^1]\n\n지원 금액은 예산의 범위에서 정한다.\n\n[^1]: 신청일 기준 ${fn} 이상 영업한 사업자에 한한다.`;
    const a = join(DATA, 'fn-old.hwpx'), b = join(DATA, 'fn-new.hwpx');
    writeFileSync(a, Buffer.from(await markdownToHwpx(md('6개월'))));
    writeFileSync(b, Buffer.from(await markdownToHwpx(md('3년'))));
    expect((await diffFiles(a, b)).stats.modified).toBe(1);
  }, 60_000);

  const P = (text: string) => ({ type: 'paragraph', text }) as IRBlock;
  it('첨자·밑줄 표지, 링크 표기, 이스케이프만 다른 문단은 같다', () => {
    const r = diffBlockLists(
      [P('채용기간<sup>*</sup> 안내'), P('누리집 [www.nrich.go.kr](http://www.nrich.go.kr) 참고'), P('2025. 1\\. 7. 마감')],
      [P('채용기간* 안내'), P('누리집 www.nrich.go.kr 참고'), P('2025. 1. 7. 마감')],
    );
    expect(r.stats).toMatchObject({ added: 0, removed: 0, modified: 0, unchanged: 3 });
  });

  it('한쪽(PDF)에서만 목록으로 읽힌 같은 글은 멀리 떨어져 있어도 같은 변경 묶음 안이면 같음이다', () => {
    const items = Array.from({ length: 10 }, (_, i) => `${i + 1}. 가온시 ${i + 1}번째 안내 사항입니다.`);
    const L = (text: string) => ({ type: 'list', listType: 'ordered', text }) as IRBlock;
    const r = settleDiff(diffBlockLists([P('머리'), ...items.map(P), P('끝')], [P('머리'), ...items.map(L), P('끝')]));
    expect(r.stats).toMatchObject({ added: 0, removed: 0, modified: 0, unchanged: 12 });
  });

  it('조 번호가 모두 밀린 큰 규정도 금방 비교한다 (1,000조 31초 걸리던 것)', () => {
    const arts = (n: number, from: number) => Array.from({ length: n }, (_, i) => P(`제${i + from}조(사업 ${i + 1}) 가온시장은 관내 ${i + 1}번째 사업에 대하여 예산의 범위에서 1000만원 이내의 보조금을 교부할 수 있다.`));
    const t0 = Date.now();
    const r = diffBlockLists(arts(1000, 1), [P('제1조(목적) 이 규정은 가온시 보조금 교부에 필요한 사항을 정한다.'), ...arts(1000, 2)]);
    expect(Date.now() - t0).toBeLessThan(budget(5000));
    expect(r.stats.added + r.stats.modified).toBeGreaterThan(0);
  });
});

describe('43차: 법령 찾기', () => {
  let drf: { base: string; requests: URL[]; close(): Promise<void> };
  beforeAll(async () => { drf = await startFakeDrf(); });
  afterAll(async () => { await drf.close(); });
  beforeEach(async () => { await updateSettings({ law: { oc: 'test-oc' }, privacy: { offline: false } }); drf.requests.length = 0; });
  const check = (text: string, base = drf.base) => lawCheck({ text }, undefined, { base, today: '2026-10-13' });

  it('따옴표 없는 법령 이름 앞의 사람 이름을 법제처 검색어로 보내지 않고, 바뀐 이름도 찾는다', async () => {
    const r = await check('민원인 홍길동이 가온 옛이름법 제3조에 따라 신청한 건을 검토하였습니다.');
    expect(r.citations[0]).toMatchObject({ status: 'renamed', current_name: '가온 새이름법' });
    const qs = drf.requests.map((u) => u.searchParams.get('query') ?? '').filter(Boolean);
    expect(qs.some((q) => q.includes('홍길동'))).toBe(false);
  });

  it('연혁 표의 날짜를 문서 날짜로 쓰지 않는다', () => {
    const text = ['가온시 개인정보 제공 업무 처리 지침', '', '| 일자 | 내용 |', '| --- | --- |', '| 2024. 3. 1. | 개정 |', '', '1. 본문입니다.', '', '2026. 10. 12.', '', '가온시장'].join('\n');
    expect(documentDate(text, '2026-10-13')?.date).toBe('2026-10-12');
  });

  it('"…활용 방법"·"…응대 요령" 같은 제목은 법령으로 보지 않는다', () => {
    const names = findCitations('직원 대상으로 「생성형 AI 활용 방법」 교육과 「민원 응대 요령」 교육을 합니다. 「가온 개인정보 시험법」 제18조에 따라 처리합니다.').map((f) => f.names[0]);
    expect(names).toEqual(['가온 개인정보 시험법']);
  });

  it('법제처가 점검 안내로 넘기면 인터넷 문제가 아니라 점검이라고 알린다', async () => {
    const srv = createServer((_req, res) => { res.writeHead(302, { location: 'https://www.law.go.kr/LSW/sorry.html' }); res.end(); });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', () => ok()));
    try {
      const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/DRF/`;
      expect((await check('「가온 개인정보 시험법」 제17조에 따라 제공합니다.', base)).note).toMatch(/점검 중/);
      expect((await lawTest(undefined, { base })).error).toMatch(/점검 중/);
    } finally {
      srv.close();
    }
  });
});

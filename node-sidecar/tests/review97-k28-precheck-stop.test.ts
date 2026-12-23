/** 결재 전 점검: 아주 큰 문서를 차례로 도는 단계 사이에서 멈춤을 본다 (97차 k28)
 *
 *  풀린 XML 30MB 넘는 문서는 표기 검사 → 쪽 나눔 살피기 → 쪽 글 조판을 차례로 돈다(6회차). 쪽 나눔 살피기는 실패를 삼키므로
 *  그 단계에서 멈추기를 눌러도 다음 단계(쪽 글: 문서를 다시 읽고 안내 글자 사본을 만든다)를 시작했고, 멈춘 점검이 결과를 냈다. */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sample } from './doc-helpers.js';

const state = { heavy: true, stopAt: '' as '' | 'fit' };
const events: string[] = [];
let ac = new AbortController();

vi.mock('../src/core/files/zip-read.js', async (orig) => {
  const real = await orig<typeof import('../src/core/files/zip-read.js')>();
  return { ...real, zipXmlBytes: (b: Uint8Array) => (state.heavy ? real.HEAVY_XML_BYTES : real.zipXmlBytes(b)) };
});
vi.mock('../src/core/gongmun/pages.js', async (orig) => {
  const real = await orig<typeof import('../src/core/gongmun/pages.js')>();
  return { ...real, pageTexts: (...a: Parameters<typeof real.pageTexts>) => { events.push('pages:start'); return real.pageTexts(...a); } };
});
vi.mock('../src/core/page-fit/index.js', async (orig) => {
  const real = await orig<typeof import('../src/core/page-fit/index.js')>();
  return {
    ...real,
    pageFitScan: async (...a: Parameters<typeof real.pageFitScan>) => {
      events.push('fit:start');
      if (state.stopAt === 'fit') {
        // 살피는 도중 멈추기를 누름: 작업자가 끝나며 멈춤 오류를 낸다
        ac.abort();
        throw Object.assign(new Error('Request cancelled'), { name: 'AbortError' });
      }
      return real.pageFitScan(...a);
    },
  };
});

const { precheck } = await import('../src/core/gongmun/precheck.js');
const REPORT = sample('4-보고서_디지털 행정 혁신 추진계획.hwpx');

beforeEach(() => {
  state.heavy = true;
  state.stopAt = '';
  events.length = 0;
  ac = new AbortController();
});

describe('결재 전 점검: 차례로 도는 단계 사이의 멈춤', () => {
  it('쪽 나눔 살피기 도중 멈추면 쪽 글 단계를 시작하지 않고 멈춤으로 끝난다', async () => {
    state.stopAt = 'fit';
    await expect(precheck({ path: REPORT }, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(events).toContain('fit:start');
    expect(events).not.toContain('pages:start');
  }, 60_000);

  it('멈추지 않으면 종전대로 끝까지 돈다', async () => {
    const r = await precheck({ path: REPORT }, ac.signal);
    expect(events).toEqual(['fit:start', 'pages:start']);
    expect(r.checked).toContain('쪽 나눔');
  }, 60_000);
});

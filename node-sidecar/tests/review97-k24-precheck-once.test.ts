/** 결재 전 점검: 한 요청이 같은 문서를 kordoc 으로 몇 번 읽고, 무거운 일을 겹쳐 돌리는가 (97차 k24)
 *
 *  2만 행 표 HWPX(1.6MB, 구역 XML 66MB) 실측: 결재 전 점검이 문서를 두 번 읽고(본문 한 번, 쪽 수 어림에 엔진 스레드에서 또 한 번:
 *  엔진이 3.6초 멈췄다) 쪽 글 조판·쪽 나눔 살피기·표기 검사 자식을 한꺼번에 돌려 최고 RSS 3.2GB 였다.
 *  시간·메모리 문턱이 아니라 구조로 본다: kordoc parse 호출 수, 큰 문서일 때 일이 시작하는 차례, 작업자 기준을 거치는지 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sample } from './doc-helpers.js';

const state = { heavy: false };
const events: string[] = [];

vi.mock('kordoc', async (orig) => {
  const real = await orig<typeof import('kordoc')>();
  return {
    ...real,
    parse: vi.fn(async (...a: Parameters<typeof real.parse>) => {
      const r = await real.parse(...a);
      events.push('parse:end');
      return r;
    }),
  };
});
// 큰 문서인 척: 풀린 XML 크기만 크게 알린다 (문서는 보통 견본)
vi.mock('../src/core/files/zip-read.js', async (orig) => {
  const real = await orig<typeof import('../src/core/files/zip-read.js')>();
  return { ...real, zipXmlBytes: (b: Uint8Array) => (state.heavy ? real.HEAVY_XML_BYTES : real.zipXmlBytes(b)) };
});
vi.mock('../src/core/kordoc-cli.js', async (orig) => {
  const real = await orig<typeof import('../src/core/kordoc-cli.js')>();
  return {
    ...real,
    runKordocCli: async (...a: Parameters<typeof real.runKordocCli>) => {
      events.push('cli:start');
      try { return await real.runKordocCli(...a); } finally { events.push('cli:end'); }
    },
  };
});
vi.mock('../src/core/gongmun/pages.js', async (orig) => {
  const real = await orig<typeof import('../src/core/gongmun/pages.js')>();
  return { ...real, pageTexts: (...a: Parameters<typeof real.pageTexts>) => { events.push('pages:start'); return real.pageTexts(...a); } };
});
vi.mock('../src/core/page-fit/index.js', async (orig) => {
  const real = await orig<typeof import('../src/core/page-fit/index.js')>();
  return { ...real, pageFitScan: (...a: Parameters<typeof real.pageFitScan>) => { events.push('fit:start'); return real.pageFitScan(...a); } };
});

const kordoc = await import('kordoc');
const { precheck } = await import('../src/core/gongmun/precheck.js');

const DOC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const REPORT = sample('4-보고서_디지털 행정 혁신 추진계획.hwpx');
const at = (name: string) => events.indexOf(name);

beforeEach(() => {
  state.heavy = false;
  events.length = 0;
  vi.mocked(kordoc.parse).mockClear();
});

describe('결재 전 점검: 문서는 한 번만 읽고, 아주 큰 문서는 무거운 일을 차례로', () => {
  it('한글 문서 하나를 점검하는 동안 kordoc parse 는 한 번만 부른다 (쪽 수 어림은 읽은 결과로)', async () => {
    const r = await precheck({ path: DOC });
    expect(r.page_count).toBeGreaterThan(0);
    expect(vi.mocked(kordoc.parse)).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('보통 문서는 쪽 글·쪽 나눔 살피기를 표기 검사와 같이 돌린다', async () => {
    const r = await precheck({ path: REPORT });
    expect(r.checked).toContain('표기법');
    expect(at('pages:start')).toBeGreaterThanOrEqual(0);
    expect(at('pages:start')).toBeLessThan(at('cli:end'));
    expect(at('fit:start')).toBeLessThan(at('cli:end'));
  }, 60_000);

  it('풀린 XML 이 30MB 넘는 문서는 표기 검사 자식이 끝난 뒤에 쪽 나눔 살피기, 그 뒤에 쪽 글을 시작한다 (결과는 같다)', async () => {
    const normal = await precheck({ path: REPORT });
    events.length = 0;
    state.heavy = true;
    const heavy = await precheck({ path: REPORT });
    expect(at('cli:end')).toBeGreaterThanOrEqual(0);
    expect(at('fit:start')).toBeGreaterThan(at('cli:end'));
    expect(at('pages:start')).toBeGreaterThan(at('fit:start'));
    expect(heavy).toEqual(normal);
  }, 120_000);
});

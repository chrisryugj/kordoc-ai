/** 표기 검사(lint, 숫자·서식 켬): 아주 큰 한글 문서는 읽기를 끝낸 뒤 kordoc 자식을 띄운다 (97차 k24)
 *
 *  2만 행 표 HWPX(1.6MB, 구역 XML 66MB) 실측: 읽기 작업자(1.5GB)와 kordoc 자식(2.3GB)이 겹쳐 최고 RSS 3.1GB 였다.
 *  차례로 돌리면 2.6GB(자식 혼자의 몫)이고 3.8초가 6.7초가 된다. 보통 문서는 그대로 같이 돌린다(느려지지 않게).
 *  구조로 본다: 읽기가 끝난 때와 자식을 띄운 때의 차례 */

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

const { lintWithText } = await import('../src/core/gongmun/lint.js');

const DOC = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const at = (name: string) => events.indexOf(name);

beforeEach(() => {
  state.heavy = false;
  events.length = 0;
});

describe('표기 검사: 아주 큰 한글 문서는 읽기를 끝낸 뒤 kordoc 자식을 띄운다', () => {
  it('보통 문서는 읽기와 자식을 같이 돌린다', async () => {
    await lintWithText({ path: DOC, numbers: true, styles: true });
    expect(at('cli:start')).toBeGreaterThanOrEqual(0);
    expect(at('cli:start')).toBeLessThan(at('parse:end'));
  }, 60_000);

  it('풀린 XML 이 30MB 넘으면 읽기가 끝난 뒤에 자식을 띄운다 (결과는 같다)', async () => {
    const normal = await lintWithText({ path: DOC, numbers: true, styles: true });
    events.length = 0;
    state.heavy = true;
    const heavy = await lintWithText({ path: DOC, numbers: true, styles: true });
    expect(at('parse:end')).toBeGreaterThanOrEqual(0);
    expect(at('cli:start')).toBeGreaterThan(at('parse:end'));
    expect(heavy).toEqual(normal);
  }, 60_000);
});

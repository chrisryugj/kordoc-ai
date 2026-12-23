/** 양식 채우기(form_fill): 큰 문서는 kordoc 채우기와 다시 읽기를 작업자에서 한다 (97차 k28)
 *
 *  2만 행 표 HWPX(1.6MB, 구역 XML 66MB)로 form_fill 을 부르면 엔진이 65~85초 멈췄다(멈춤 감시 120초에 가깝다):
 *  kordoc fillHwpx 가 칸마다 표의 모든 칸을 다시 훑어 엔진 스레드에서 돌고, 채운 뒤 확인하는 읽기(parse)도 엔진 스레드였다.
 *  시간 문턱이 아니라 구조로 본다: 큰 문서일 때 kordoc 의 fillHwpx·parse 가 작업자 잡 안에서만 불리는지, 결과는 같은지 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { sample, setupEnv } from './doc-helpers.js';

const state = { xmlBytes: 0 };
const where = new AsyncLocalStorage<string>();
const events: string[] = [];

vi.mock('../src/core/files/zip-read.js', async (orig) => {
  const real = await orig<typeof import('../src/core/files/zip-read.js')>();
  return { ...real, zipXmlBytes: (b: Uint8Array) => state.xmlBytes || real.zipXmlBytes(b) };
});
// 작업자 잡은 시험에서 같은 스레드에서 돈다: 어느 잡 안에서 불렸는지만 적는다
vi.mock('../src/infra/worker.js', async (orig) => {
  const real = await orig<typeof import('../src/infra/worker.js')>();
  return { ...real, runJob: ((kind: string, data: unknown, opts?: never) => where.run(kind, () => real.runJob(kind, data, opts))) as typeof real.runJob };
});
vi.mock('kordoc', async (orig) => {
  const real = await orig<typeof import('kordoc')>();
  return {
    ...real,
    parse: (async (...a: Parameters<typeof real.parse>) => { events.push(`parse@${where.getStore() ?? '엔진'}`); return real.parse(...a); }) as typeof real.parse,
    fillHwpx: (async (...a: Parameters<typeof real.fillHwpx>) => { events.push(`fill@${where.getStore() ?? '엔진'}`); return real.fillHwpx(...a); }) as typeof real.fillHwpx,
  };
});

const { formFill, formSchema } = await import('../src/core/fill/index.js');
const FORM = sample('3-민원서류_정보공개 청구서.hwpx');
const MB = 1024 * 1024;
setupEnv();

const fillOnce = async () => {
  const schema = await formSchema({ input_path: FORM });
  const labels = schema.fields.slice(0, 3).map((f) => f.label);
  expect(labels).toEqual(['청구인 성명', '주민등록번호', '주소']);
  events.length = 0;
  const r = await formFill({ input_path: FORM, values: Object.fromEntries(labels.map((l, i) => [l, `값 ${i + 1}`])), dry_run: true, include_doc: true });
  expect(r.success).toBe(true);
  expect(r.filled.length).toBeGreaterThan(0);
  return r;
};

beforeEach(() => { state.xmlBytes = 0; events.length = 0; });

describe('양식 채우기: 큰 문서는 채우기와 다시 읽기를 작업자에서', () => {
  it('보통 서식은 종전대로 엔진 스레드에서 채우고 읽는다', async () => {
    await fillOnce();
    expect(events).toContain('fill@엔진');
    expect(events).toContain('parse@엔진');
    expect(events.filter((e) => !e.endsWith('@엔진'))).toEqual([]);
  }, 60_000);

  it('풀린 XML 이 30MB 아래면(29MB) 작업자를 띄우지 않는다 (작업자 하나에 1.4초씩 든다)', async () => {
    state.xmlBytes = 29 * MB;
    await fillOnce();
    expect(events).toContain('fill@엔진');
    expect(events.filter((e) => !e.endsWith('@엔진'))).toEqual([]);
  }, 60_000);

  it('풀린 XML 이 30MB 넘으면 kordoc 채우기(hwpx-fill 잡)와 채운 뒤 확인하는 읽기(parse 잡)를 작업자에서 한다 (결과는 같다)', async () => {
    const normal = await fillOnce();
    state.xmlBytes = 31 * MB;
    const big = await fillOnce();
    expect(events.filter((e) => e.endsWith('@엔진'))).toEqual([]);
    expect(events).toContain('fill@hwpx-fill');
    expect(events).toContain('parse@parse');
    expect(big).toEqual(normal);
  }, 60_000);
});

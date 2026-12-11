/** 60차 리뷰 M1: AI 초안의 표기법 고쳐 쓰기(2단계) 답 꼴이 다르면(lines 가 배열이 아님·답이 null) 영어 TypeError 로 다 쓴 초안까지 실패했다.
 *  서식대로 새로 쓰기도 같은 fixLines 를 쓴다. 꼴이 다르면 첫 초안 그대로, 2단계의 어떤 오류도 첫 초안을 버리지 않는다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { startFakeOpenAi, lastUser, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));
// 2단계(꼴을 정해 받는 고쳐 쓰기)만 공급자 오류로 끝나거나, 그때 사용자가 멈춘 것처럼 한다
const fail = vi.hoisted(() => ({ fix: false, stop: null as AbortController | null }));
vi.mock('../src/infra/llm/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/infra/llm/index.js')>();
  const ask = (o: Parameters<typeof real.ask>[0]) => {
    if (o.schema && fail.stop) { fail.stop.abort(); return Promise.reject(new DOMException('멈춤', 'AbortError')); }
    if (o.schema && fail.fix) return Promise.reject(new Error('500 Internal Server Error'));
    return real.ask(o);
  };
  return { ...real, ask };
});

import { updateSettings } from '../src/infra/config.js';
import { draftDocument } from '../src/core/ai/draft.js';
import { writeFromTemplate } from '../src/core/ai/template-write.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r60-draftfix-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;

let fake: FakeServer;
let reply: (b: ChatBody, n: number) => string = () => '';

beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b, n) => reply(b, n) });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

// 표기법 error("2026.3.5.")가 나는 초안
const BAD = '# 체육대회 개최 알림\n\n1. 관련: 총무과-1234(2026.3.5.)\n2. 체육대회를 개최하고자 합니다.\n\n붙임: 신청서 1부.';
const ask = { instruction: '직원 체육대회 개최 알림 공문을 써 줘', preset: '기안문' };

describe('60차 M1: 초안 고쳐 쓰기 답 꼴이 달라도 첫 초안을 지킨다', () => {
  it.each([
    ['lines 가 배열이 아니라 객체', JSON.stringify({ lines: { line: 3, text: '1. 관련: 총무과-1234(2026. 3. 5.)' } })],
    ['답이 null', 'null'],
    ['lines 가 숫자', JSON.stringify({ lines: 3 })],
    ['답이 배열', JSON.stringify([{ line: 3, text: '1. 관련: 총무과-1234(2026. 3. 5.)' }])],
  ])('%s', async (_n, fix) => {
    reply = (b) => (lastUser(b).includes('지적된 줄') ? fix : BAD);
    const r = await draftDocument(ask, signal());
    expect(r.markdown).toContain('체육대회를 개최하고자 합니다.');
    expect(r.markdown).toContain('총무과-1234(2026.3.5.)');
  });

  it('줄 목록에 빈 항목이 섞여도 맞는 줄은 고친다', async () => {
    reply = (b) => (lastUser(b).includes('지적된 줄') ? JSON.stringify({ lines: [null, 7, { line: 3, text: '1. 관련: 총무과-1234(2026. 3. 5.)' }] }) : BAD);
    const r = await draftDocument(ask, signal());
    expect(r.markdown).toContain('총무과-1234(2026. 3. 5.)');
  });

  it('고쳐 쓰기 요청이 공급자 오류로 끝나도 첫 초안을 돌려주고 알린다', async () => {
    reply = () => BAD;
    fail.fix = true;
    try {
      const r = await draftDocument(ask, signal()) as { markdown: string; note?: string };
      expect(r.markdown).toContain('체육대회를 개최하고자 합니다.');
      expect(r.note ?? '').toMatch(/표기법/);
    } finally {
      fail.fix = false;
    }
  });

  it('멈춤은 첫 초안으로 덮지 않고 멈춤 그대로 끝난다', async () => {
    reply = () => BAD;
    fail.stop = new AbortController();
    try {
      await expect(draftDocument(ask, fail.stop.signal)).rejects.toThrow(/멈춤/);
    } finally {
      fail.stop = null;
    }
  });
});

describe('60차 M1: 서식대로 새로 쓰기도 같은 고쳐 쓰기를 쓴다', () => {
  async function sample(): Promise<string> {
    const md = '# 가온천 산책로 정비 계획\n\n## 추진 배경\n\n□ 산책로 노후 민원 32건(2025년)\n\n## 추진 계획\n\n□ 노면 정비 1.2km\n\n□ 조명 20기 교체\n';
    const path = join(dir, '견본.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx(md, { gongmun: { preset: '개조식' } })));
    return path;
  }
  const ab = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

  it.each([
    ['답 꼴이 다름', false],
    ['공급자 오류', true],
  ])('%s: 고쳐 쓰지 못해도 문서를 만들고 남은 지적을 돌려준다', async (_n, providerFails) => {
    const path = await sample();
    const skeleton = await parse(ab(readFileSync(path)), { layoutTables: 'keep' });
    const sk = skeleton.success ? skeleton.markdown : '';
    reply = (b) => (lastUser(b).includes('지적된 줄') ? JSON.stringify({ lines: { line: 1, text: 'x' } }) : sk.replace('노면 정비 1.2km', '결론적으로 노면 정비 1.2km'));
    fail.fix = providerFails;
    try {
      const r = await writeFromTemplate({ path, instruction: '같은 내용으로 다시', output_path: join(dir, `결과-${providerFails}.hwpx`) }, signal());
      const md = (await parse(ab(readFileSync(r.output_path)))).markdown ?? '';
      expect(md).toContain('노면 정비 1.2km');
      expect(r.findings.length).toBeGreaterThan(0);
    } finally {
      fail.fix = false;
    }
  });
});

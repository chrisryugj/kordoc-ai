/** 하나를 띄워 차례로 쓰는 채우기 작업자의 수명 (97차 k44)
 *
 *  1) 요청 하나를 작업자에 넘기지 못하면(스레드를 만들 수 없음, 메모리가 모자라 서식을 복사하지 못함) 그 요청이 "채우는 중"으로 남아,
 *     그 뒤의 채우기가 모두 엔진을 다시 켤 때까지 끝나지 않았다(9회차부터: 그 앞에는 호출마다 작업자를 따로 띄웠다).
 *  2) 멈춤 신호가 닿지 않던 두 길: 서식함·작업 AI·MCP 의 빈칸 채우기(template_fill)는 신호를 받지 않아 멈춘 뒤에도 끝까지 채워
 *     "_채움" 파일을 만들었고(1만 행 표 서식에서 11초), 값이 든 문서를 양식으로 쓴 명부 짝 미리보기는 남는 값을 견주는 채우기가 끝까지 돌았다.
 *  가짜 작업자로 본다: 무엇을 보냈고 언제 끝냈는지 */

import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest';
import type { EventEmitter } from 'node:events';
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sample, setupEnv } from './doc-helpers.js';

type Req = { id: number; buf: ArrayBuffer; values: Record<string, string>; blocked?: string[] };
type Fake = EventEmitter & { posted: Req[]; ended: boolean };
const made = vi.hoisted(() => [] as unknown[]) as Fake[];
/** 다음에 띄울 때·보낼 때 던질 횟수 */
const broken = vi.hoisted(() => ({ start: 0, send: 0 }));
vi.mock('node:worker_threads', async (orig) => {
  const real = await orig<typeof import('node:worker_threads')>();
  const { EventEmitter } = await import('node:events');
  class FakeWorker extends EventEmitter {
    stdout = { pipe() {} };
    stderr = { pipe() {} };
    posted: unknown[] = [];
    ended = false;
    constructor() {
      super();
      // Node 가 스레드를 만들지 못하면 생성자가 이 꼴로 던진다 (src/node_worker.cc StartThread)
      if (broken.start > 0) { broken.start--; throw Object.assign(new Error('Worker initialization failure: EAGAIN'), { code: 'ERR_WORKER_INIT_FAILED' }); }
      made.push(this as never);
    }
    terminate() { this.ended = true; return Promise.resolve(0); }
    postMessage(m: unknown) {
      if (m === 'close') return;
      if (broken.send > 0) { broken.send--; throw new DOMException('Data cannot be cloned, out of memory.', 'DataCloneError'); }
      this.posted.push(m);
    }
  }
  return { ...real, Worker: FakeWorker };
});

const { setWorkerEntry } = await import('../src/infra/worker.js');
const { FILL_TUNING, fillRaw } = await import('../src/core/fill/worker.js');
const { mailMergePlan } = await import('../src/core/template/index.js');
const { RpcRouter } = await import('../src/rpc/router.js');
const { registerAllMethods } = await import('../src/rpc/methods/index.js');
const kordoc = await import('kordoc');

setWorkerEntry(new URL('file:///k44-entry.mjs'));
const env = setupEnv();
const FORM = sample('3-민원서류_정보공개 청구서.hwpx');
const bytes = readFileSync(FORM);
const buf = () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const failed = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);
/** 가짜 작업자가 받은 요청에 진짜 kordoc 으로 답한다 */
const answer = async (w: Fake, req: Req) => w.emit('message', { type: 'msg', value: { id: req.id, ok: true, value: await kordoc.fillHwpx(req.buf, req.values, req.blocked ? new Set(req.blocked) : undefined) } });
/** 보낸 요청에 차례로 답한다. stopAt 에 맞는 요청이 오면 답하지 않고 그것을 받은 작업자를 돌려준다 */
async function serve(stopAt: (r: Req) => boolean): Promise<Fake> {
  let n = 0;
  for (const end = Date.now() + 25_000; Date.now() < end;) {
    const [w, req] = made.flatMap((m) => m.posted.map((r) => [m, r] as const))[n] ?? [];
    if (!w || !req) { await sleep(3); continue; }
    n++;
    if (stopAt(req)) return w;
    await answer(w, req);
  }
  throw new Error('기다리던 요청이 오지 않음');
}

beforeEach(async () => {
  // 앞 시험의 작업자는 쉬어서 끝난다
  Object.assign(FILL_TUNING, { cells: 0, minXml: 0, holdMs: 5 });
  await sleep(150);
  made.length = 0;
  Object.assign(broken, { start: 0, send: 0 });
});

// 답하지 않은 요청이 남았으면(실패한 시험) 그 작업자를 죽은 것으로 해 다음 시험의 줄을 비운다
afterEach(async () => { for (let i = 0; i < 20 && made.some((m) => !m.ended); i++) { made.filter((m) => !m.ended).forEach((m) => { m.ended = true; m.emit('exit', 1); }); await sleep(5); } });

describe('작업자에 넘기지 못한 채우기 뒤', () => {
  it.each([
    ['작업자 스레드를 만들지 못함', 'start'],
    ['메모리가 모자라 서식을 복사해 보내지 못함', 'send'],
  ] as const)('%s: 그 채우기만 할 일을 적은 문장으로 실패하고, 줄에 선 것과 다음 채우기는 된다', async (_name, at) => {
    broken[at] = 1;
    const first = failed(fillRaw(buf(), { 주소: '첫째' }));
    const second = fillRaw(buf(), { 주소: '둘째' });
    expect((await first)?.message).toMatch(/^양식을 채울 작업을 시작하지 못했습니다\. .*다시 해 보세요\.$/);
    await serve((r) => r.values.주소 === '둘째').then((w) => answer(w, w.posted.at(-1)!));
    expect((await second).filled.map((f) => f.value)).toEqual(['둘째']);
    const third = fillRaw(buf(), { 주소: '셋째' });
    await serve((r) => r.values.주소 === '셋째').then((w) => answer(w, w.posted.at(-1)!));
    expect((await third).filled.map((f) => f.value)).toEqual(['셋째']);
  }, 60_000);
});

describe('멈춤 신호가 채우기 작업자까지 닿는다', () => {
  let router: InstanceType<typeof RpcRouter>;
  let used = '';
  beforeAll(async () => {
    router = new RpcRouter();
    registerAllMethods(router);
    used = join(env.work, '작년 신청서.hwpx');
    writeFileSync(used, Buffer.from(await kordoc.markdownToHwpx(['# 교육 신청서', '', '| 신청자 성명 | 이한결 | 신청자 소속 | 총무과 |', '| --- | --- | --- | --- |', '| 연락처 | 010-2345-6789 | 비고란 |  |', ''].join('\n'))));
  });

  it('서식 칸 채우기(template_fill): 멈추면 바로 끝나고, 멈춘 뒤에 결과 파일이 생기지 않는다', async () => {
    const form = join(env.work, 'k44 청구서.hwpx');
    copyFileSync(FORM, form);
    const run = router.dispatch('template_fill', { path: form, values: { 주소: '가온시 시청로 1' }, __stream: 'k44-fill' }, 1);
    const w = await serve(() => true);
    expect(w.ended).toBe(false);
    await router.dispatch('cancel', { stream: 'k44-fill' });
    const r = await Promise.race([run, sleep(5000).then(() => '끝나지 않음')]);
    expect(r).toMatchObject({ error: { message: 'Request cancelled' } });
    expect(w.ended).toBe(true);
    expect(readdirSync(env.out).filter((n) => n.normalize('NFC').startsWith('k44 청구서'))).toEqual([]);
  }, 60_000);

  it('작업 AI 도구로 부른 채우기(agent_tool_run fill_form)도 같다', async () => {
    const run = router.dispatch('agent_tool_run', { name: 'fill_form', input: { path: used, values: { '신청자 성명': '김가온' } }, scope: { files: [used], said: ['채워 줘'] }, __stream: 'k44-agent' }, 2);
    const w = await serve(() => true);
    await router.dispatch('cancel', { stream: 'k44-agent' });
    const r = await Promise.race([run, sleep(5000).then(() => '끝나지 않음')]);
    expect(r).not.toBe('끝나지 않음');
    expect(w.ended).toBe(true);
    expect(readdirSync(env.out).filter((n) => n.normalize('NFC').startsWith('작년 신청서'))).toEqual([]);
  }, 60_000);

  it('명부 짝 미리보기: 값이 든 문서를 양식으로 써 남는 값을 견주는 채우기 도중에 멈춰도 바로 끝난다', async () => {
    const roster = join(env.work, '명부.csv');
    writeFileSync(roster, '신청자 성명\n김가온\n이나래\n');
    const ac = new AbortController();
    const plan = failed(mailMergePlan({ template_path: used, data_path: roster }, ac.signal));
    // 남는 값 견주기는 열마다 "명부1" 같은 견본 값을 넣어 채운다
    const w = await serve((r) => Object.values(r.values).includes('명부1'));
    expect(w.ended).toBe(false);
    ac.abort();
    const err = await Promise.race([plan, sleep(5000).then(() => '끝나지 않음')]);
    expect((err as Error)?.name).toBe('AbortError');
    expect(w.ended).toBe(true);
  }, 60_000);
});

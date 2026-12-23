/**
 * 97차 k30: 처리 안 된 Promise 거절(콜백 안의 async 함수가 던짐, 받지 않은 Promise 의 실패).
 * 엔진 입구(main.ts, 작업자 스레드 입구이기도 하다)는 로그만 남겼다. 그 실패에 기대던 요청의 Promise 는 끝나지 않아
 * 응답이 나가지 않고, 앱 쪽 호출은 응답 상한(30분~6시간)까지 매달렸다.
 * → 2초 안에 아무도 받지 않은 거절은 그 요청(주 스레드: 요청 문맥으로 찾는다)을 오류로 끝내고, 작업자 스레드는 처리 안 된 예외처럼 끝낸다.
 * 늦게 받은 거절과 다른 요청은 건드리지 않는다. 실제 엔진(src/main.ts)에 가짜 메서드·잡만 끼워 본다
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDE = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = mkdtempSync(join(tmpdir(), 'kordoc-lost-reject-'));

interface Line { id?: number | null; result?: unknown; error?: { code: number; message: string }; method?: string }

let engine: ChildProcess;
let logs = '';
const waiting = new Map<number, (l: Line) => void>();
let nextId = 1;

function call(method: string, params: Record<string, unknown> = {}, ms = 10_000): Promise<Line | 'no answer'> {
  const id = nextId++;
  return new Promise<Line | 'no answer'>((resolve) => {
    const t = setTimeout(() => { waiting.delete(id); resolve('no answer'); }, ms);
    waiting.set(id, (l) => { clearTimeout(t); resolve(l); });
    engine.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}
const messageOf = (r: Line | 'no answer') => (r === 'no answer' ? r : r.error?.message ?? '');

beforeAll(async () => {
  engine = spawn(process.execPath, ['--import', 'tsx', '--import', './tests/fixtures/fake-rpc-methods.ts', '--import', './tests/fixtures/fake-worker-jobs.ts', 'src/main.ts'], {
    cwd: SIDE,
    env: { ...process.env, KORDOC_AI_DATA_DIR: data, KORDOC_MODEL_CACHE: join(data, 'models'), NODE_OPTIONS: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  engine.stderr!.setEncoding('utf8');
  engine.stderr!.on('data', (d: string) => { logs += d; });
  let buf = '';
  engine.stdout!.setEncoding('utf8');
  engine.stdout!.on('data', (d: string) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let msg: Line;
      try { msg = JSON.parse(line) as Line; } catch { continue; }
      if (typeof msg.id === 'number' && !msg.method) { waiting.get(msg.id)?.(msg); waiting.delete(msg.id); }
    }
  });
  expect(await call('ping', {}, 60_000)).toMatchObject({ result: 'pong' });
}, 90_000);

afterAll(() => {
  engine?.kill('SIGKILL');
  rmSync(data, { recursive: true, force: true });
});

describe('처리 안 된 Promise 거절 (실제 엔진)', () => {
  it('주 스레드: 그 요청을 할 일을 적은 오류로 끝낸다 (종전: 응답 없음). 같이 돌던 요청은 그대로 끝난다', async () => {
    const other = call('__slow_ok');
    const message = messageOf(await call('__lost_reject'));
    expect(message).toMatch(/작업 도중 오류가 나서 끝내지 못했습니다.*다시 시도/);
    expect(message).not.toMatch(/boom|inner step|[—–]/);
    // 원래 오류는 로그에
    expect(logs).toMatch(/unhandledRejection: Error: inner step failed: boom/);
    expect(await other).toMatchObject({ result: { ok: true } });
    expect(await call('ping')).toMatchObject({ result: 'pong' });
  }, 60_000);

  it('주 스레드: 늦게 받은 거절은 실패가 아니다', async () => {
    expect(await call('__late_handled')).toMatchObject({ result: { ok: true } });
  }, 60_000);

  it('작업자 스레드: 도중에 멈췄다고 알리고 끝낸다 (종전: 응답 없음). 다음 요청은 새 작업자로 돈다', async () => {
    const message = messageOf(await call('__job', { kind: '__late_reject' }));
    expect(message).toMatch(/문서 처리 작업이 도중에 멈췄습니다.*다시 시도/);
    expect(await call('__job', { kind: '__ok', n: 7 })).toMatchObject({ result: { n: 7 } });
  }, 60_000);

  it('작업자 스레드: 늦게 받은 거절은 실패가 아니다', async () => {
    expect(await call('__job', { kind: '__late_handled' })).toMatchObject({ result: { ok: true } });
  }, 60_000);
});

/**
 * 97차 k27: 작업자 스레드가 메모리 부족 말고 다른 까닭으로 끝날 때.
 * 5회차는 메모리 부족(ERR_WORKER_OUT_OF_MEMORY)만 한국어 안내로 바꾸고 "그 밖의 작업자 오류는 그대로 넘긴다"고 했고, 시험은 가짜 Worker 였다.
 * 실제 엔진(src/main.ts)과 실제 작업자 스레드로 처리 안 된 예외·강제 종료·멈춤 신호의 문장과, 끝난 뒤 다음 요청이 새 작업자로 도는지를 본다
 * (가짜 잡만 끼운다). 고친 것은 없고 지금 동작을 잡아 둔다
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDE = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = mkdtempSync(join(tmpdir(), 'kordoc-worker-end-'));

interface Line { id?: number | null; result?: unknown; error?: { code: number; message: string }; method?: string }

let engine: ChildProcess;
let logs = '';
const waiting = new Map<number, (l: Line) => void>();
let nextId = 1;

function send(method: string, params: Record<string, unknown> = {}, ms = 15_000): { id: number; answer: Promise<Line | 'no answer'> } {
  const id = nextId++;
  const answer = new Promise<Line | 'no answer'>((resolve) => {
    const t = setTimeout(() => { waiting.delete(id); resolve('no answer'); }, ms);
    waiting.set(id, (l) => { clearTimeout(t); resolve(l); });
    engine.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  return { id, answer };
}
const call = (method: string, params: Record<string, unknown> = {}, ms?: number) => send(method, params, ms).answer;
const messageOf = (r: Line | 'no answer') => (r === 'no answer' ? r : r.error?.message ?? '');

beforeAll(async () => {
  engine = spawn(process.execPath, ['--import', 'tsx', '--import', './tests/fixtures/fake-worker-jobs.ts', 'src/main.ts'], {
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

/** 같은 잡 이름의 다음 요청이 새 작업자에서 끝까지 도는지 */
async function nextRuns(n: number): Promise<number> {
  const r = await call('__job', { kind: '__ok', n });
  expect(r).toMatchObject({ result: { n } });
  return ((r as Line).result as { thread: number }).thread;
}

describe('작업자가 끝난 까닭 알림 (실제 작업자 스레드)', () => {
  it('정상: 작업자에서 돌고, 요청마다 새 작업자다', async () => {
    const a = await nextRuns(1);
    const b = await nextRuns(2);
    expect(a).toBeGreaterThan(0);
    expect(b).not.toBe(a);
  }, 60_000);

  it('처리 안 된 예외: 영어 오류가 화면으로 가지 않고 할 일을 적은 문장으로 끝난다, 원래 오류는 로그에', async () => {
    // 작업자 입구(main.ts)의 uncaughtException 처리가 로그를 남기고 그 스레드를 끝낸다 → runJob 의 exit 안내
    const message = messageOf(await call('__job', { kind: '__late_throw' }));
    expect(message).toMatch(/문서 처리 작업이 도중에 멈췄습니다.*다시 시도/);
    expect(message).not.toMatch(/Cannot read|undefined|[—–]/);
    expect(logs).toMatch(/uncaughtException: Cannot read properties of undefined/);
    // 엔진은 살아 있고(작업자의 process.exit 는 그 스레드만 끝낸다) 다음 요청은 새 작업자로 돈다
    expect(await call('ping')).toMatchObject({ result: 'pong' });
    await nextRuns(3);
  }, 60_000);

  it('강제 종료: 도중에 멈췄다고 알리고 다음 요청은 새 작업자로 돈다', async () => {
    expect(messageOf(await call('__job', { kind: '__exit' }))).toMatch(/문서 처리 작업이 도중에 멈췄습니다/);
    await nextRuns(4);
  }, 60_000);

  it('멈춤 신호: 취소로 끝나고(작업자를 끝낸다) 다음 요청은 새 작업자로 돈다', async () => {
    const { id, answer } = send('__job', { kind: '__hang' });
    await new Promise((r) => setTimeout(r, 1500));
    await call('cancel', { id });
    expect(messageOf(await answer)).toBe('Request cancelled');
    await nextRuns(5);
  }, 60_000);
});

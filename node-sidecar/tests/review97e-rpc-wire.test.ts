/**
 * 97차 k17: 엔진과 앱 사이의 응답 길.
 * 결과를 JSON 으로 못 바꾸면(큰 정수·자기를 품은 객체·V8 글 길이 한도를 넘는 결과) 응답 쓰기가 던져 응답이 나가지 않았고,
 * 앱 쪽 호출은 응답 상한(30분~6시간)까지 "진행 중"으로 매달렸다. 실제 엔진(src/main.ts)을 띄우고 가짜 메서드만 끼워 본다
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDE = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = mkdtempSync(join(tmpdir(), 'kordoc-wire-'));

interface Line { id?: number | null; result?: unknown; error?: { code: number; message: string }; method?: string; params?: Record<string, unknown> }

let engine: ChildProcess;
/** 엔진 stdout 에 나온 줄 (그대로) */
const raw: string[] = [];
/** 엔진 stderr 에 나온 글 */
let logs = '';
const waiting = new Map<number, (l: Line) => void>();
let nextId = 1;

/** 요청을 보내고 그 id 의 응답을 기다린다. ms 안에 안 오면 'no answer' */
function call(method: string, params: Record<string, unknown> = {}, ms = 5000): Promise<Line | 'no answer'> {
  const id = nextId++;
  return new Promise((resolve) => {
    const t = setTimeout(() => { waiting.delete(id); resolve('no answer'); }, ms);
    waiting.set(id, (l) => { clearTimeout(t); resolve(l); });
    engine.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

beforeAll(async () => {
  engine = spawn(process.execPath, ['--import', 'tsx', '--import', './tests/fixtures/fake-rpc-methods.ts', 'src/main.ts'], {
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
      if (!line.trim()) continue;
      raw.push(line);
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

describe('결과를 JSON 으로 못 바꿀 때', () => {
  it('큰 정수·자기를 품은 객체: 응답 없이 매달리지 않고, 그 호출에 할 일을 적은 오류가 온다', async () => {
    for (const method of ['__bigint', '__circular']) {
      const r = await call(method);
      expect(r, method).not.toBe('no answer');
      const message = (r as Line).error?.message ?? '';
      expect(message, method).toMatch(/결과를 앱으로 보내지 못했습니다.*다시 시도/);
      expect(message, method).not.toMatch(/[—–]|BigInt|circular/i);
    }
    // 엔진은 그대로 답한다
    expect(await call('ping')).toMatchObject({ result: 'pong' });
  });

  it('글 길이 한도를 넘는 결과: 줄여서 다시 하라고 알린다', async () => {
    const r = await call('__too_long');
    expect(r).not.toBe('no answer');
    expect((r as Line).error?.message).toMatch(/결과가 너무 커서.*줄여/);
  });
});

describe('진행 알림을 JSON 으로 못 바꿀 때', () => {
  it('그 알림만 버리고 일은 끝까지 한다 (알림 쓰기가 던지면 하던 일이 영어 오류로 실패했다)', async () => {
    expect(await call('__progress_bigint')).toEqual({ jsonrpc: '2.0', id: expect.any(Number), result: { done: true } });
  });
});

describe('의존 패키지가 console 로 쓴 글', () => {
  it('stdout 에 섞이지 않고 로그(stderr)로 간다: stdout 은 JSON-RPC 전용이고, 응답처럼 생긴 줄은 다른 호출의 답으로 읽힌다', async () => {
    const from = raw.length;
    const first = nextId;
    expect(await call('__console')).toMatchObject({ result: { ok: true } });
    expect(await call('ping')).toMatchObject({ result: 'pong' });
    const strangers = raw.slice(from).filter((line) => {
      try {
        const msg = JSON.parse(line) as Line;
        return !(typeof msg.id === 'number' && msg.id >= first) && !(msg.id === undefined && msg.method);
      } catch { return true; }
    });
    expect(strangers).toEqual([]);
    expect(logs).toContain('[lib] loaded');
    expect(logs).toContain('[lib] debug');
  });
});

describe('문서 글이 열쇠인 답에 반쪽 글자가 들었을 때', () => {
  it('값뿐 아니라 열쇠도 고쳐 보낸다: 짝 없는 서로게이트 이스케이프가 든 줄은 앱(serde_json)이 읽지 못한다', async () => {
    const from = raw.length;
    const r = await call('__half_key');
    expect((r as Line).result).toEqual({ values: { '성명 \uFFFD': '홍길동', '직위 😀': '주무관 \uFFFD' }, rows: [{ '\uFFFD': 1 }] });
    const line = raw.slice(from).find((l) => l.includes('홍길동')) ?? '';
    expect(line).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
  });
});

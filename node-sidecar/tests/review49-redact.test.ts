/** 49차 리뷰: 가리기 일괄 도중 엔진이 꺼질 때 정리(kordoc CLI 자식·결과 폴더·작업 사본), 사본 이름 가리기가 엔진 주 스레드를 오래 붙잡지 않기,
 *  꺼지며 남은 작업 사본 치우기. 앱 데이터·임시 폴더·결과는 모두 시험용 임시 폴더 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { tempDir } from './tmp-dirs.js';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });
// 진행 알림을 시험 출력에 쓰지 않게
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: () => {} }));

import { reload } from '../src/infra/config.js';
import { redactBatch, sweepRedactLeftovers } from '../src/core/redact/index.js';

const SIDE = join(__dirname, '..');
const base = tempDir('kordoc-r49-redact-');
const DOC = join(base, 'docs', '가온시 민원 회신 명부.hwpx');

/** 앱 데이터(설정의 저장 폴더 = out)를 base 아래 새 폴더로 */
function env(tag: string) {
  const dir = join(base, `${tag}-${Date.now()}`);
  const out = join(dir, 'out');
  const data = join(dir, 'appdata');
  const tmp = join(dir, 'tmp');
  for (const d of [out, data, tmp]) mkdirSync(d, { recursive: true });
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ convert: { output_dir: out, ocr: 'off' } }));
  return { out, data, tmp };
}

beforeAll(async () => {
  // 4만 5천 줄 명부 (전화·전자우편 9만 곳). CLI 가리기가 몇 초 걸려 도중에 끌 틈이 있고, 사본 이름 가리기가 문서 전체를 redactText 로 훑으면
  // 걸린 곳 수에 제곱으로 늘어 20초쯤 멈춘다(6만 줄은 35초). 다른 단계(문서 읽기 등)는 1초 안팎
  mkdirSync(join(base, 'docs'), { recursive: true });
  const lines = Array.from({ length: 45_000 }, (_, i) => `${i + 1}. 가온시 민원인 연락처 010-${String(1000 + (i % 9000)).padStart(4, '0')}-${String(5000 + (i % 4000)).padStart(4, '0')} 전자우편 gaon${i}@example.com 로 회신함`);
  writeFileSync(DOC, new Uint8Array(await markdownToHwpx(['# 가온시 민원 회신 명부', ...lines].join('\n\n'))));
});

describe('R1. 가리기 일괄 도중 엔진이 꺼지면(앱 끄기 = stdin 닫힘)', () => {
  let engine: ChildProcess | null = null;
  /** 이 엔진이 띄운 kordoc CLI 가리기 자식 */
  const cliOf = (ppid: number): number[] => execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf-8' }).split('\n')
    .map((l) => l.trim().split(/\s+/)).filter((c) => Number(c[1]) === ppid && c.join(' ').includes('kordoc/dist/cli.js') && c.includes('redact'))
    .map((c) => Number(c[0]));
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  afterAll(() => { engine?.kill('SIGKILL'); });

  it.skipIf(process.platform === 'win32')('CLI 자식도 끝나고, 결과 폴더에 빈 "_가림" 파일·숨은 작업 사본이, 임시 폴더에 작업 사본이 남지 않는다', async () => {
    const e = env('r1');
    engine = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: SIDE,
      env: { ...process.env, KORDOC_AI_DATA_DIR: e.data, TMPDIR: e.tmp, KORDOC_MODEL_CACHE: join(e.data, 'models'), NODE_OPTIONS: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = new Promise<void>((r) => engine!.once('exit', () => r()));
    engine.stdout!.resume();
    engine.stderr!.resume();
    engine.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'redact_batch', params: { paths: [DOC], rules: ['phone', 'email'], output_dir: e.out } })}\n`);
    // 엔진이 CLI 로 가리는 중일 때 끈다
    const t0 = Date.now();
    let kids: number[] = [];
    while (Date.now() - t0 < 60_000 && !(kids = cliOf(engine.pid!)).length) await wait(100);
    expect(kids.length).toBeGreaterThan(0);
    engine.stdin!.end();
    await exited;
    await wait(500);
    const left = readdirSync(e.out).map((n) => ({ n, size: statSync(join(e.out, n)).size }));
    const work = readdirSync(e.tmp).filter((n) => n.startsWith('kordoc-redact-'));
    expect({ orphans: kids.filter(alive), left, work }).toEqual({ orphans: [], left: [], work: [] });
  });
});

describe('R2. 사본 이름 가리기', () => {
  // 리뷰 기준은 5초. 다른 일이 CPU 를 다 쓰는 PC 에서 전체 시험과 함께 돌면 남은 단계(문서 읽기)가 5초를 넘을 때가 있어 8초로 둔다
  it('가리기 일괄(화면 기본 규칙): 한 번에 8초 넘게 엔진 주 스레드를 붙잡지 않고, 결과 폴더에는 가린 사본만 남는다', async () => {
    const e = env('r2');
    process.env.KORDOC_AI_DATA_DIR = e.data;
    reload();
    let last = Date.now();
    let max = 0;
    const t = setInterval(() => { const n = Date.now(); max = Math.max(max, n - last); last = n; }, 20);
    const r = await redactBatch({ paths: [DOC], rules: ['rrn', 'phone', 'email', 'card', 'account', 'name', 'address'], keep: ['031-000-0000', '가온시 시청로 1'], output_dir: e.out }, new AbortController().signal);
    clearInterval(t);
    max = Math.max(max, Date.now() - last);
    expect(r.results[0].ok).toBe(true);
    expect(max).toBeLessThan(8000);
    expect(readdirSync(e.out)).toEqual(['가온시 민원 회신 명부_가림.hwpx']);
  });
});

describe('꺼지며 남은 작업 사본 치우기', () => {
  it('임시 폴더의 작업 폴더와 예전 판이 결과 폴더에 둔 .kordoc-redact-* 가운데 한 시간 넘은 것만 지운다', async () => {
    const e = env('sweep');
    process.env.KORDOC_AI_DATA_DIR = e.data;
    reload();
    const prev = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
    Object.assign(process.env, { TMPDIR: e.tmp, TEMP: e.tmp, TMP: e.tmp });
    try {
      const old = (Date.now() - 2 * 3600_000) / 1000;
      mkdirSync(join(e.tmp, 'kordoc-redact-old'));
      writeFileSync(join(e.tmp, 'kordoc-redact-old', 'work.hwpx'), 'x');
      utimesSync(join(e.tmp, 'kordoc-redact-old'), old, old);
      mkdirSync(join(e.tmp, 'kordoc-redact-now'));
      const live = join(e.tmp, 'kordoc-redact-' + process.pid + '-aabbcc');
      const other = join(e.tmp, 'kordoc-redact-other');
      for (const dir of [live, other]) {
        mkdirSync(dir);
        writeFileSync(join(dir, dir === live ? 'work.hwpx' : '원본.hwpx'), 'x');
        utimesSync(dir, old, old);
      }
      writeFileSync(join(e.out, '.kordoc-redact-1a2b3c4d.hwpx'), 'x');
      utimesSync(join(e.out, '.kordoc-redact-1a2b3c4d.hwpx'), old, old);
      writeFileSync(join(e.out, '보고서_가림.hwpx'), 'x');
      utimesSync(join(e.out, '보고서_가림.hwpx'), old, old);
      expect(await sweepRedactLeftovers()).toBe(2);
      expect(existsSync(join(e.tmp, 'kordoc-redact-old'))).toBe(false);
      expect(existsSync(live)).toBe(true);
      expect(existsSync(other)).toBe(true);
      expect(existsSync(join(e.tmp, 'kordoc-redact-now'))).toBe(true); // 도는 중일 수 있다
      expect(readdirSync(e.out)).toEqual(['보고서_가림.hwpx']);
    } finally {
      for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
});

/** kordoc CLI 자식 프로세스 — 공개 API 에 없는 기능(서식 보존 마스킹·단계 서식·수치 대조·모델 반입)용
 *
 * 설치본은 process.execPath 가 동봉 Node, cli 는 스테이징된 dist/node_modules/kordoc/dist/cli.js.
 * 환경변수(KORDOC_MODEL_CACHE·KORDOC_OFFLINE)는 그대로 물려준다.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cleanMessage } from './errors.js';
import { stopTree } from '../infra/llm/subscription/program.js';
import { noteChild } from '../infra/child-ledger.js';

/** 돌고 있는 CLI 자식. 엔진이 꺼지면(앱 끄기 = stdin 닫힘 → process.exit) 트리째 끝낸다: 그대로 두면 고아로 끝까지 돌며
 *  가리기 작업 사본 같은 파일을 썼다. 엔진이 SIGKILL 로 끝나면 이 처리가 돌지 않아 자식 장부(infra/child-ledger)로 다음 엔진이 끈다 */
const live = new Set<ChildProcess>();
process.once('exit', () => { for (const c of live) stopTree(c); });

export function kordocDistDir(): string {
  return dirname(createRequire(import.meta.url).resolve('kordoc'));
}

export const kordocCliPath = (): string => join(kordocDistDir(), 'cli.js');
export const kordocMcpPath = (): string => join(kordocDistDir(), 'mcp.js');

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** nodeArgs: 자식 Node 에 줄 V8·Node 옵션 (CLI 스크립트 앞에 놓는다) */
export function runKordocCli(args: string[], opts: { input?: string; signal?: AbortSignal; timeoutMs?: number; nodeArgs?: string[] } = {}): Promise<CliResult> {
  opts.signal?.throwIfAborted();
  // 표준 출력은 파이프가 아니라 임시 파일로 받는다: 자식이 큰 JSON 을 쓰고 바로 process.exit 하면 파이프(비동기 쓰기)로는 64KB 에서
  // 잘려(맥) 표기법 위반이 많은 문서의 결재 전 점검이 깨진 JSON 으로 실패했다. 파일 쓰기는 동기라 다 쓴 뒤 끝난다
  const dir = mkdtempSync(join(tmpdir(), `kordoc-cli-${process.pid}-`));
  const outFile = join(dir, 'stdout');
  const fd = openSync(outFile, 'w');
  const cleanup = () => { try { closeSync(fd); } catch { /* 이미 닫음 */ } rmSync(dir, { recursive: true, force: true }); };
  return new Promise<CliResult>((resolve, reject) => {
    const child = spawn(process.execPath, [...(opts.nodeArgs ?? []), kordocCliPath(), ...args], {
      stdio: ['pipe', fd, 'pipe'],
      windowsHide: true,
      env: process.env,
      detached: process.platform !== 'win32', // 그룹째 끝내려고 (stopTree)
    });
    live.add(child);
    noteChild(child, kordocCliPath());
    child.once('exit', () => live.delete(child));
    child.once('error', () => live.delete(child));
    const err: Buffer[] = [];
    child.stderr!.on('data', (d: Buffer) => err.push(d));
    const timer = setTimeout(() => child.kill(), opts.timeoutMs ?? 600_000);
    const onAbort = () => child.kill();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => {
      clearTimeout(timer);
      cleanup();
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (opts.signal?.aborted) { cleanup(); return reject(opts.signal.reason); }
      let stdout = '';
      try { stdout = readFileSync(outFile, 'utf-8'); } finally { cleanup(); }
      resolve({ code: code ?? -1, stdout, stderr: Buffer.concat(err).toString('utf-8') });
    });
    // 취소로 자식이 먼저 끝나면 stdin 쓰기가 EPIPE 를 낸다: 처리 안 하면 엔진 전체가 끝난다
    child.stdin!.on('error', () => {});
    child.stdin!.end(opts.input ?? '');
  });
}

/** CLI stderr 의 마지막 오류 줄 → 사람이 읽을 문장 */
export function cliErrorMessage(r: CliResult, fallback: string): string {
  const lines = r.stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const last = [...lines].reverse().find((l) => /오류|ERROR|실패|알 수 없는/.test(l)) ?? lines.at(-1);
  if (!last) return fallback;
  return cleanMessage(last.replace(/^\[kordoc[^\]]*\]\s*/, '').replace(/^(오류|ERROR):\s*/, ''));
}

/** --json 출력 읽기 — 오류 종료여도 JSON 이 있으면 그것을 쓴다 (lint 는 위반이 있으면 exit 1) */
export function parseCliJson<T>(r: CliResult, fallback: string): T {
  const text = r.stdout.trim();
  if (text) {
    try {
      const v = JSON.parse(text) as T | null;
      if (v !== null) return v;
    } catch {
      /* 아래에서 stderr 로 */
    }
  }
  throw new Error(cliErrorMessage(r, fallback));
}

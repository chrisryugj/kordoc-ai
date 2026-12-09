/** 엔진이 띄운 자식 프로세스 장부 (kordoc CLI·구독 프로그램)
 *
 * 엔진이 SIGKILL 로 끝나면(멈춤 감시의 다시 켜기 `manager.rs` kill_child, 앱 끄기 3초 뒤 죽이기) exit 처리가 돌지 않아,
 * 엔진이 띄운 자식(맥은 그룹째 끄려고 detached 로 띄워 엔진과 따로 산다)이 고아로 남아 일을 끝까지 했다(결과 파일을 쓰고 구독 사용량을 썼다).
 * 자식을 띄울 때마다 pid 와 알아볼 표지(명령 줄에 든 경로)를 앱 데이터 `engine-children/<엔진 pid>.json` 에 적고,
 * 새 앱 엔진이 켤 때 주인 엔진이 없는 장부의 자식을 트리째 끈다. 끄기 전에 그 pid 의 지금 명령 줄에 표지가 있고 부모가 죽은 그 엔진인지
 * (맥은 1) 본다(pid 는 같은 프로그램이 다시 쓸 수 있다). 주인이 살아 있는 장부(바깥 AI 프로그램이 띄운 MCP 엔진)와, 프로세스를 알아보지
 * 못한 때는 건드리지 않는다.
 * Windows Job 객체(KILL_ON_JOB_CLOSE)는 쓰지 않는다: 엔진이 기본 앱으로 연 문서(탐색기 → 한글)까지 그 Job 에 들어가 앱을 끄면 같이 꺼진다.
 */

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './config.js';
import { winTool } from './win-tools.js';

export type LedgerEntry = { pid: number; mark: string };
export type Ledger = { owner: LedgerEntry; children: LedgerEntry[] };

export const ledgerDir = () => join(dataDir(), 'engine-children');
/** 이 엔진의 장부 파일 (켜기 전에는 적지 않는다: 시험·작업자 스레드) */
let file: string | null = null;
const kids = new Map<number, string>();

function save(): void {
  if (!file) return;
  try {
    if (!kids.size) { unlinkSync(file); return; }
    mkdirSync(ledgerDir(), { recursive: true });
    const ledger: Ledger = { owner: { pid: process.pid, mark: process.argv[1] ?? '' }, children: [...kids].map(([pid, mark]) => ({ pid, mark })) };
    writeFileSync(file, JSON.stringify(ledger));
  } catch { /* 장부는 덤: 못 적어도 자식은 띄운다 */ }
}

/** 이 엔진의 장부를 켠다 (엔진 main 에서, 남은 장부를 읽은 뒤). 제대로 끝날 때는 자식을 이미 끝냈으니 장부를 지운다 */
export function enableChildLedger(): void {
  file = join(ledgerDir(), `${process.pid}.json`);
  process.once('exit', () => { kids.clear(); save(); });
}

/** 띄운 자식을 적는다. mark: 그 자식 명령 줄에 반드시 드는 글 (JS 입구·실행 파일 경로) */
export function noteChild(child: ChildProcess, mark: string): void {
  const pid = child.pid;
  if (!file || !pid) return;
  kids.set(pid, mark);
  save();
  const drop = () => { if (kids.delete(pid)) save(); };
  child.once('exit', drop);
  child.once('error', drop);
}

type Proc = { ppid: number; cmd: string };

/** pid 마다 지금 부모 pid·명령 줄 (없는 pid 는 빠진다). 알아보지 못했으면(ps·PowerShell 이 막힘·시간 초과) null */
async function processes(pids: number[]): Promise<Map<number, Proc> | null> {
  const out = new Map<number, Proc>();
  if (!pids.length) return out;
  const text = await new Promise<string | null>((res) => {
    // ps 는 없는 pid 가 섞이면(다 없어도) 1로 끝난다: 그것은 실패가 아니다
    const done = (err: (Error & { code?: unknown }) | null, stdout: string) => res(!err || (process.platform !== 'win32' && err.code === 1) ? stdout ?? '' : null);
    if (process.platform === 'win32') {
      const filter = pids.map((p) => `ProcessId=${p}`).join(' OR ');
      // 사용자 이름이 한글인 경로가 깨지지 않게 UTF-8 로 받는다
      const script = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { [string]$_.ProcessId + [char]9 + [string]$_.ParentProcessId + [char]9 + [string]$_.CommandLine }`;
      execFile(winTool('powershell'), ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf-8', timeout: 20_000, windowsHide: true }, done).stdin?.end();
    } else {
      execFile('/bin/ps', ['-ww', '-o', 'pid=,ppid=,command=', '-p', pids.join(',')], { encoding: 'utf-8', timeout: 10_000 }, done);
    }
  });
  if (text === null) return null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), { ppid: Number(m[2]), cmd: m[3] });
  }
  return out;
}

/** 장부의 자식이 맞나: 명령 줄에 표지가 있고, 부모가 죽은 그 엔진이다. 표지만 보면 pid 를 다시 쓴 같은 프로그램
 *  (살아 있는 MCP 엔진이 띄운 kordoc CLI, Codex 앱이 띄운 codex.exe)을 끌 수 있었다. 맥은 부모가 죽으면 부모가 1(launchd)로 바뀌고,
 *  Windows 는 부모 번호를 그대로 둔다 */
function orphanOf(p: Proc | undefined, mark: string, owner: number): boolean {
  if (!p || !carries(p.cmd, mark)) return false;
  return p.ppid === owner || (process.platform !== 'win32' && p.ppid === 1);
}

const carries = (cmd: string | undefined, mark: string) => {
  if (cmd === undefined || !mark) return false;
  return process.platform === 'win32' ? cmd.toLowerCase().includes(mark.toLowerCase()) : cmd.includes(mark);
};

/** 프로세스 트리째 끈다 (맥·리눅스는 detached 로 띄워 pid 가 곧 그룹) */
function killTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    return new Promise((res) => {
      spawn(winTool('taskkill'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => res()).on('exit', () => res());
    });
  }
  try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 그새 끝남 */ } }
  return Promise.resolve();
}

/** 새 앱 엔진이 켤 때: 주인 엔진이 없는 장부의 자식 가운데 명령 줄이 맞는 것을 끄고 장부를 지운다. 끈 수.
 *  장부 읽기는 부르는 순간 동기로 한다(이 엔진이 자식을 띄워 제 장부를 적기 전에): 이 엔진 pid 이름의 장부는 같은 pid 를 썼던 옛 엔진 것이다 */
export async function sweepOrphanChildren(): Promise<number> {
  const found: Array<{ path: string; ledger: Ledger | null; mine: boolean }> = [];
  let names: string[] = [];
  try { names = readdirSync(ledgerDir()).filter((n) => /^\d+\.json$/.test(n)); } catch { return 0; }
  for (const name of names) {
    const path = join(ledgerDir(), name);
    let ledger: Ledger | null = null;
    try { ledger = JSON.parse(readFileSync(path, 'utf-8')) as Ledger; } catch {
      // 못 읽는 장부: 다른 엔진이 지금 쓰는 중일 수 있어 한 시간 지난 것만 치운다
      try { if (Date.now() - statSync(path).mtimeMs < 60 * 60_000) continue; } catch { continue; }
    }
    const mine = name === `${process.pid}.json`;
    if (mine) try { unlinkSync(path); } catch { /* 없음 */ }
    found.push({ path, ledger, mine });
  }
  const pids = new Set<number>();
  for (const { ledger } of found) {
    if (!ledger) continue;
    if (ledger.owner?.pid) pids.add(ledger.owner.pid);
    for (const c of ledger.children ?? []) if (Number.isInteger(c.pid) && c.pid > 0) pids.add(c.pid);
  }
  pids.delete(process.pid);
  const procs = await processes([...pids]);
  // 프로세스를 알아보지 못했다: 주인이 살았는지 모르니 끄지도, 장부를 지우지도 않는다 (다음 엔진이 다시 본다)
  if (!procs) return 0;
  let n = 0;
  for (const { path, ledger, mine } of found) {
    // 주인 엔진이 아직 산다 (MCP 엔진·다른 사용자 세션의 앱 엔진): 그 자식은 일하는 중이다
    if (ledger && !mine && carries(procs.get(ledger.owner?.pid)?.cmd, ledger.owner?.mark ?? '')) continue;
    for (const c of ledger?.children ?? []) {
      if (!orphanOf(procs.get(c.pid), c.mark, ledger!.owner?.pid)) continue;
      await killTree(c.pid);
      n++;
    }
    if (!mine) try { unlinkSync(path); } catch { /* 이미 지움 */ }
  }
  return n;
}

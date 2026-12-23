/** 이 PC의 작업 흔적 지우기 — 공용 PC·PC 반납 전에 앱이 남긴 문서 사본을 한 번에 지운다.
 *
 * 지우는 것: 복구 사본(recovery/), 새로 쓰기 작업 사본, 임시 폴더의 붙여 넣기·PDF 작업·인쇄·수합·브라우저 프로필·구독 프로그램 지시문·우클릭 목록,
 *   앱이 쓴 판의 기록(편집기 저장·만든 결과·지켜보기 결과의 경로 표: 다룬 문서의 이름이 든다).
 * 남기는 것: 설정(기관 정보·키), 서식·문체·기관 문서, 받은 공문 목록, 사용자가 저장한 결과 파일.
 * 쓰는 중이라 지우지 못한 것은 건너뛰고 수만 돌려준다.
 */

import { lstatSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dataDir } from '../../infra/config.js';
import { betweenMarks, markWiped } from '../files/backup.js';
import { forgetWritten } from '../watch/written.js';

/** 임시 폴더에서 이 앱이 만드는 이름 (각 모듈의 이름과 같게 둔다) */
const TEMP_NAMES: RegExp[] = [
  /^kordoc-pdf-work$/,
  /^kordoc-print$/,
  /^kordoc-gather-/,
  /^kordoc-ai-chrome-/,
  /^kordoc-sub-/,
  // kordoc-agy-pending 은 지울 구독 대화 기록의 표시라 남긴다 (지우면 그 기록을 못 지운다)
  /^kordoc-agy-(?!pending$)/,
  /^kordoc-batch-\d+\.json$/,
];

/** 앱 데이터의 "앱이 쓴 판" 기록 (덮어쓰기 전 백업이 본다: core/files/backup.ts·core/watch/written.ts). 편집기로 저장한 문서·만든 결과·
 *  지켜보기 결과의 전체 경로가 들어 최근 문서 목록과 같은 흔적이다. 지우면 그 파일을 다음에 덮을 때 한 번 백업한다(조이는 쪽).
 *  깨져서 옮겨 둔 지켜보기 기록(.broken-*)과 그 기록을 쓰다 꺼져 남은 임시 파일(.<pid>.tmp)에도 경로가 남는다. 이름은 두 모듈과 같게 둔다.
 *  편집기·결과 기록의 임시 파일(.kordoc-<uuid>.tmp)은 다음 기록 쓰기가 한 시간 뒤 치운다(io sweepTemps): 쓰는 중인 것과 가를 수 없어 여기서 지우지 않는다 */
const WRITTEN_MARKS = /^(?:editor-written|results-written|watch-written)\.json(?:\.broken-\d+|\.\d+\.tmp)?$/;

// 새 작업은 엔진 PID를 넣어 앱과 MCP가 서로의 작업 사본을 지우지 않는다.
const JOB_DIR = /^kordoc-(cli|redact)-(?:([1-9]\d*)-)?[A-Za-z0-9]{6}$/;

export function hasLiveOwner(name: string): boolean {
  const pid = JOB_DIR.exec(name)?.[2];
  if (!pid) return false;
  try {
    process.kill(Number(pid), 0); // 신호를 보내지 않고 프로세스 유무만 확인
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** 가리는 중에 엔진이 꺼지면 사본 손질과 저장용 임시 파일도 남을 수 있다. */
export function isRedactWorkFile(name: string): boolean {
  return /^work\.(?:hwpx?(?:\.md)?|md)$/.test(name)
    || /^\.\d+_가림\.hwpx?$/.test(name.normalize('NFC'))
    || /^\.kordoc-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.tmp$/.test(name);
}

function pickTemp(dir: string, name: string, r: WipeResult): boolean {
  if (TEMP_NAMES.some((re) => re.test(name))) return true;
  const job = JOB_DIR.exec(name);
  if (!job) return false;
  if (hasLiveOwner(name)) { r.skipped++; return false; }
  const path = join(dir, name);
  if (!lstatSync(path).isDirectory()) return false;
  // PID가 없는 예전 판도 함께 정리한다. 같은 모양의 다른 폴더는 건드리지 않는다.
  const entries = readdirSync(path, { withFileTypes: true });
  const known = entries.filter((f) => f.isFile() && (job[1] === 'cli' ? f.name === 'stdout' : isRedactWorkFile(f.name)));
  if (known.length === entries.length) return true;
  if (known.length) r.skipped++;
  return false;
}

export interface WipeResult {
  removed: number;
  /** 사용 중이거나 접근하지 못해 남은 항목 */
  skipped: number;
}

function rmEach(dir: string, pick: (name: string) => boolean, r: WipeResult): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') r.skipped++;
    return;
  }
  for (const name of names) {
    try {
      if (!pick(name)) continue;
      const p = join(dir, name);
      // 파일은 unlink: Node 24.13 은 한글 폴더 안 파일에 rmSync 를 부르면 말없이 죽는다
      if (lstatSync(p).isDirectory()) rmSync(p, { recursive: true, force: true });
      else unlinkSync(p);
      r.removed++;
    } catch {
      r.skipped++;
    }
  }
}

export function wipeTraces(dirs: { data?: string; temp?: string } = {}): WipeResult {
  const data = dirs.data ?? dataDir();
  // Node tmpdir() 은 TEMP 를, Rust 는 TMP 를 먼저 본다: 둘이 다른 PC 에서 Rust 가 쓴 붙여 넣은 글·묶음 목록이 남았다 → 셋 다 훑는다
  const temps = dirs.temp ? [dirs.temp] : [...new Set([tmpdir(), process.env.TMP, process.env.TEMP].filter((d): d is string => !!d))];
  const r: WipeResult = { removed: 0, skipped: 0 };
  rmEach(join(data, 'recovery'), () => true, r);
  rmEach(join(data, '작업 사본'), () => true, r);
  // 지우기 앞뒤로 표지를 바꾼다: 다른 엔진(앱과 MCP)이 표를 읽고 바꿔 넣는 사이에 지우면 그 엔진이 옛 표를 되살렸다.
  // 앞의 것은 지우기 전에 읽기 시작한 쓰기가, 뒤의 것은 표지를 본 뒤 지워지기 전의 표를 읽은 쓰기가 알아보게 (97차 k42)
  markWiped(data);
  rmEach(data, (n) => WRITTEN_MARKS.test(n), r);
  markWiped(data);
  forgetWritten();
  for (const temp of temps) {
    rmEach(temp, (n) => pickTemp(temp, n, r), r);
    // 붙여 넣은 글·그림 (Rust 가 %TEMP%\kordoc-ai\clipboard_* 로 쓴다)
    rmEach(join(temp, 'kordoc-ai'), (n) => n.startsWith('clipboard_'), r);
  }
  return r;
}

/** RPC 가 부르는 길: 편집기·결과 기록 쓰기가 끝난 틈에 지운다 (기록을 잇달아 쓰는 일괄 작업 중에 눌러도 지운 경로가 되살아나지 않게) */
export const wipeTracesQueued = (dirs: { data?: string; temp?: string } = {}): Promise<WipeResult> => betweenMarks(() => wipeTraces(dirs));

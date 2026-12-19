/** 효과 집계 — 어떤 일을 몇 건 처리했는지 이 PC(앱 데이터 폴더)에만 기록한다
 *
 * 아낀 시간 = 건수 × 기준 시간(분). 기준 시간은 "손으로 할 때 걸리는 시간"의 **가정치**라
 * 화면에 가정임을 밝히고 설정(impact.baselines)에서 기관 실정에 맞게 바꾸게 한다.
 * 밖으로는 아무것도 보내지 않는다.
 */

import { closeSync, existsSync, fsyncSync, linkSync, openSync, readFileSync, mkdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';
import type { InboxBroken, UsageReport } from '../types/rpc-contract.js';
import { dataDir, getSettings } from './config.js';
import { brokenMark } from './list-file.js';
import { logger } from './logger.js';
import { LOCKED } from './rename.js';

type Params = Record<string, unknown>;
type Counter = (params: Params, result: unknown) => number;

const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
const okCount = (result: unknown) => {
  const r = result as { results?: Array<{ ok?: boolean }> } | undefined;
  return r?.results ? r.results.filter((x) => x.ok).length : 1;
};

/** 집계할 일 — key 는 화면·보고서에 쓰는 이름, baseline 은 손으로 할 때의 가정치(분/단위) */
export const TASKS: Record<string, { key: string; label: string; unit: string; baseline: number; count: Counter }> = {
  generate_hwpx: { key: 'draft', label: '공문서 작성', unit: '건', baseline: 30, count: (p) => (p.preview_only || p.no_usage ? 0 : 1) },
  ai_draft: { key: 'ai_draft', label: 'AI 초안', unit: '건', baseline: 20, count: () => 1 },
  template_fill: { key: 'fill', label: '서식 칸 채우기', unit: '건', baseline: 10, count: () => 1 },
  mail_merge: { key: 'merge_docs', label: '명부로 문서 만들기', unit: '장', baseline: 5, count: (_p, r) => len((r as { outputs?: unknown[] })?.outputs) },
  collect_run: { key: 'collect', label: '문서 수합', unit: '문서', baseline: 5, count: (_p, r) => (r as { rows?: number })?.rows ?? 0 },
  // 문서 수합 화면·작업 도구(collect_submissions)가 부르는 것. 앞서 만든 수합을 늦게 온 파일까지 넣어 다시 만드는 것(output_path)은
  // 이미 센 제출물을 또 세므로 세지 않는다. 엑셀 줄 수가 아니라 모은 제출 파일 수 (400명 명단 CSV 하나가 400문서였다)
  collect_gather: { key: 'collect', label: '문서 수합', unit: '문서', baseline: 5, count: (p, r) => (p.output_path ? 0 : (r as { submissions?: number })?.submissions ?? 0) },
  redact: { key: 'redact', label: '개인정보 가리기', unit: '문서', baseline: 15, count: (p) => (p.dry_run ? 0 : 1) },
  redact_batch: { key: 'redact', label: '개인정보 가리기', unit: '문서', baseline: 15, count: (_p, r) => okCount(r) },
  convert: { key: 'convert', label: '문서를 글로 바꾸기', unit: '문서', baseline: 5, count: (p) => (p.save === false ? 0 : 1) },
  convert_batch: { key: 'convert', label: '문서를 글로 바꾸기', unit: '문서', baseline: 5, count: (_p, r) => okCount(r) },
  to_hwpx: { key: 'to_hwpx', label: 'PDF·스캔을 한글로', unit: '문서', baseline: 20, count: () => 1 },
  to_hwpx_batch: { key: 'to_hwpx', label: 'PDF·스캔을 한글로', unit: '문서', baseline: 20, count: (_p, r) => okCount(r) },
  // 읽지 못한 OCR 은 던지지 않고 success:false 로 끝난다(쪽 수 없음): 그것까지 1쪽으로 셌다
  ocr: { key: 'ocr', label: '스캔 읽기(OCR)', unit: '쪽', baseline: 3, count: (_p, r) => ((r as { success?: boolean })?.success === false ? 0 : (r as { page_count?: number })?.page_count ?? 1) },
  // 표를 찾아 파일로 저장한 문서만. 일괄 "표를 엑셀로"·빠른 동작은 표 없는 문서도 { tables: [] } 로 끝나는데(allow_empty) 그것까지 10분씩 셌다
  tables_extract: { key: 'tables', label: '표를 엑셀로', unit: '문서', baseline: 10, count: (_p, r) => ((r as { output_path?: string })?.output_path || len((r as { tables?: unknown[] })?.tables) ? 1 : 0) },
  // 화면에 띄운 비교만 센다 (같은 비교를 HTML·엑셀로 저장할 때 또 세지 않게)
  compare: { key: 'compare', label: '문서 비교', unit: '건', baseline: 20, count: (p) => (p.export ? 0 : 1) },
  // 비교 화면이 띄우는 비교 (compare 와 같은 줄: 이것이 빠져 화면으로 비교해도 "문서 비교"가 늘 0건이었다)
  compare_visual: { key: 'compare', label: '문서 비교', unit: '건', baseline: 20, count: () => 1 },
  compare_hwpx: { key: 'compare_hwpx', label: '신구대조표 만들기', unit: '건', baseline: 60, count: () => 1 },
  // 합친 파일만 (넣지 못한 파일은 failed 로 돌아온다: 그것까지 셌다)
  bundle_pdf: { key: 'bundle', label: '결재·공개용 합본 PDF', unit: '파일', baseline: 2, count: (p, r) => Math.max(0, len(p.paths) - len((r as { failed?: unknown[] })?.failed)) },
  ai_summarize: { key: 'summary', label: 'AI 요약', unit: '건', baseline: 15, count: () => 1 },
  ai_review: { key: 'review', label: 'AI 검토', unit: '건', baseline: 15, count: () => 1 },
  lint: { key: 'lint', label: '표기법 검사', unit: '건', baseline: 10, count: (p) => (p.path ? 1 : 0) },
  // 결재 전 점검(작업대 검토 탭): 표기법 검사를 안에서 돌린다(lint 를 따로 부르지 않음). 이것이 빠져 "표기법 검사"가 늘 0건이었다
  precheck: { key: 'lint', label: '표기법 검사', unit: '건', baseline: 10, count: (p) => (p.path ? 1 : 0) },
  ai_extract: { key: 'ai_extract', label: '여러 문서에서 항목 뽑기', unit: '문서', baseline: 5, count: (_p, r) => len((r as { rows?: unknown[] })?.rows) },
  seal: { key: 'seal', label: '도장 찍기', unit: '건', baseline: 3, count: (_p, r) => ((r as { placed?: number })?.placed ? 1 : 0) },
  export_pdf: { key: 'pdf', label: 'PDF로 저장', unit: '문서', baseline: 2, count: () => 1 },
  // 새로 생긴 줄만: 같은 공문을 다시 넣으면(같은 파일 갱신·HWPX 와 PDF 사본) 그 줄이 items 에 또 와서 넣을 때마다 5분씩 쌓였다
  inbox_add: { key: 'inbox', label: '받은 공문 정리', unit: '문서', baseline: 5, count: (_p, r) => (r as { added?: number })?.added ?? 0 },
  // 저장한 지출조서만 (클립보드 표만 만들 때는 세지 않는다). 영수증 한 장 = 지출조서 한 줄 옮겨 적기
  receipt_report: { key: 'receipt', label: '영수증으로 지출조서', unit: '장', baseline: 5, count: (p, r) => (p.save === false ? 0 : (r as { count?: number })?.count ?? 0) },
  law_check: { key: 'law', label: '법령 근거 확인', unit: '건', baseline: 10, count: (_p, r) => ((r as { checked?: boolean })?.checked ? 1 : 0) },
};

const pad2 = (n: number) => String(n).padStart(2, '0');
/** 이 PC 시각 기준 달 YYYY-MM (UTC 로 자르면 한국은 매달 1일 0~9시 기록이 지난달로 간다) */
const localMonth = (now = new Date()) => `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
const localDay = (d: Date) => (Number.isNaN(d.getTime()) ? '' : `${localMonth(d)}-${pad2(d.getDate())}`);

interface UsageFile {
  version: 1;
  since: string;
  /** 기록 지우기 시각: 지우기 전 기록을 들고 있던 다른 엔진(MCP)이 저장해도 시작일을 이보다 앞당기지 않는다 */
  cleared_at?: string;
  /** 'YYYY-MM' → key → 건수 */
  months: Record<string, Record<string, number>>;
  /** 깨진 기록 파일을 옆으로 옮기고 새로 시작했다는 표지 (받은 공문 목록과 같은 꼴). 안내 닫기(usage_dismiss_broken)까지 함께 적는다 */
  broken?: InboxBroken;
}

/** 파일에 적어 둔 깨진 기록 표지 (꼴이 틀리면 없음) */
function keptMark(b: unknown): InboxBroken | undefined {
  if (!b || typeof b !== 'object') return undefined;
  const { file: f, at, empty } = b as Record<string, unknown>;
  if (typeof f !== 'string' || !f) return undefined;
  return { file: f, ...(typeof at === 'string' && at ? { at } : {}), ...(empty === true ? { empty: true } : {}) };
}

/** 한 달 한 일 종류 건수의 상한 (이보다 크면 손으로 고친 값으로 보고 버린다) */
const MAX_COUNT = 10_000_000;

/** 읽은 기록의 꼴을 맞춘다: months 가 빠진 파일(JSON 은 맞음)에서 효과 화면이 영어 TypeError 로 막히고 그 뒤 건수가 하나도 안 쌓였다.
 *  숫자가 아닌 건수·꼴이 틀린 달은 버린다. 판이 다르면 null */
function shape(raw: unknown): UsageFile | null {
  const o = raw as { version?: unknown; since?: unknown; cleared_at?: unknown; months?: unknown; broken?: unknown } | null;
  if (!o || typeof o !== 'object' || o.version !== 1) return null;
  const at = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : undefined);
  const months: UsageFile['months'] = {};
  for (const [mon, counts] of Object.entries(o.months && typeof o.months === 'object' ? o.months : {})) {
    // 달은 "YYYY-MM"(01~12)만, 건수는 0 이상 정수만: 음수·소수·1e308 건수와 "2025-13" 달이 화면에 "-2시간 -30분"·끝없는 수로 나왔다
    if (!counts || typeof counts !== 'object' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mon)) continue;
    months[mon] = Object.fromEntries(Object.entries(counts as Record<string, unknown>).filter((e): e is [string, number] => Number.isSafeInteger(e[1]) && (e[1] as number) >= 0 && (e[1] as number) <= MAX_COUNT));
  }
  const cleared_at = at(o.cleared_at);
  const broken = keptMark(o.broken);
  // 시작일이 빠졌거나 날짜가 아니면 기록이 든 가장 이른 달의 1일(이 PC 시각). "지금"으로 채우면 2024년 기록이 든 채 "오늘부터"로 보였다
  const first = Object.keys(months).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort()[0];
  const fromMonths = first ? new Date(Number(first.slice(0, 4)), Number(first.slice(5)) - 1, 1).toISOString() : undefined;
  return { version: 1, since: at(o.since) ?? fromMonths ?? new Date().toISOString(), ...(cleared_at ? { cleared_at } : {}), months, ...(broken ? { broken } : {}) };
}

const file = () => join(dataDir(), 'usage.json');
let data: UsageFile | null = null;
let saveTimer: NodeJS.Timeout | null = null;
/** 마지막 저장 뒤 이 엔진이 더한 건수 — 저장할 때 파일의 지금 기록에 얹는다. 앱 엔진과 MCP 엔진이 같은 파일에 저장해서, 통째로 쓰면
 *  서로의 건수를 지웠다(기록 파일을 잠깐 못 읽고 빈 기록으로 시작한 때도 같다) */
let pending: Record<string, Record<string, number>> = {};
/** 기록 지우기 — 다음 저장은 파일과 합치지 않고 비운 기록으로 덮는다 */
let cleared = false;
/** 깨진 기록 안내 닫기: 다음 저장은 파일에 적힌 표지를 빼고 쓴다 */
let dismissing = false;
/** 저장 한 번에 실은 것: 더한 건수, 기록 지우기였는지, 안내 닫기였는지 */
interface Unsaved { counts: Record<string, Record<string, number>>; cleared: boolean; dismissed?: boolean }

function load(): UsageFile {
  if (data) return data;
  try {
    if (existsSync(file())) data = shape(JSON.parse(readFileSync(file(), 'utf-8')));
  } catch (err) {
    logger.warn(`[usage] 기록 파일을 못 읽어 새로 시작: ${err}`);
  }
  data ??= { version: 1, since: new Date().toISOString(), months: {} };
  return data;
}

/** 파일의 지금 기록. 없으면 null, 다른 프로세스가 쥐어 못 읽으면 'busy', 깨졌거나(잘림·0바이트) 판이 다르면 읽은 글({ text }) */
function readDisk(): UsageFile | null | 'busy' | { text: string } {
  let text: string;
  try {
    if (!existsSync(file())) return null;
    text = readFileSync(file(), 'utf-8');
  } catch {
    return 'busy';
  }
  try {
    const d = shape(JSON.parse(text));
    if (d) return d;
  } catch { /* 아래에서 깨진 파일로 */ }
  return { text };
}

/** 깨진 기록 파일을 옆(usage.json.broken-<시각>)으로 옮긴다(못 옮기면 읽은 글을 그 이름으로 써 둔다). 잠금 안에서 부른다.
 *  예전엔 깨진 파일을 없는 파일처럼 보고 이 엔진의 기록으로 덮어, 끝이 잘린 파일에 1건 저장하면 누적 기록이 남김없이 사라졌다 */
function setAside(text: string): InboxBroken {
  const keep = `${file()}.broken-${Date.now()}`;
  try { renameSync(file(), keep); } catch {
    try { writeFileSync(keep, text, { flag: 'wx' }); } catch { /* 남기지 못하면 표지만 */ }
  }
  logger.warn(`[usage] 기록 파일을 못 읽어 ${basename(keep)} 로 옮기고 새로 시작`);
  return brokenMark(existsSync(keep) ? keep : file(), text);
}

/** 파일의 기록에 이 엔진이 아직 쓰지 못한 몫(pending)을 얹는다. 시작일은 이 엔진이 먼저 시작했으면 앞당기되 기록 지우기 시각 앞으로는
 *  당기지 않는다: 지우기 전 기록을 들고 있던 MCP 엔진이 한 번 저장하면 시작일이 지우기 전 날짜로 돌아갔다 */
function withPending(disk: UsageFile): UsageFile {
  for (const [mon, counts] of Object.entries(pending)) {
    const m = (disk.months[mon] ??= {});
    for (const [k, v] of Object.entries(counts)) m[k] = (m[k] ?? 0) + v;
  }
  if (data && data.since < disk.since && !(disk.cleared_at && data.since < disk.cleared_at)) disk.since = data.since;
  return disk;
}

/** 저장할 기록 — 파일의 지금 기록(다른 엔진이 그사이 저장한 몫 포함)에 이 엔진이 더한 몫을 얹는다. 파일을 못 읽으면(다른 프로세스가 쥠)
 *  null: 이번 저장은 건너뛰고 더한 몫은 다음 저장으로. 깨진 파일·없는 파일은 이 엔진의 기록으로 쓴다.
 *  돌려주는 것은 이번 저장에 실은 몫: 쓰기가 실패하면 keep 으로 되돌린다 */
function mergeDisk(): Unsaved | null {
  if (!data) return { counts: {}, cleared: false };
  if (cleared) {
    cleared = false;
    pending = {};
    return { counts: {}, cleared: true };
  }
  const disk = readDisk();
  if (disk === 'busy') return null;
  // 깨진 파일은 옆에 남기고 이 엔진의 기록(읽어 둔 누적 기록이 있으면 그것)으로 쓴다. 표지는 안내를 닫을 때까지 함께 적는다
  if (disk && 'text' in disk) data.broken = setAside(disk.text);
  else if (disk) data = withPending(disk);
  const counts = pending;
  pending = {};
  const dismissed = dismissing;
  dismissing = false;
  if (dismissed) delete data.broken;
  return { counts, cleared: false, ...(dismissed ? { dismissed } : {}) };
}

/** 쓰지 못한 몫을 다음 저장으로 넘긴다. 저장 전에 비우기만 하면, 다른 프로그램이 파일을 쥔 순간의 건수가 다음 저장 때 파일 값에 덮여 사라졌다 */
function keep(sent: Unsaved): void {
  for (const [mon, counts] of Object.entries(sent.counts)) {
    const p = (pending[mon] ??= {});
    for (const [k, v] of Object.entries(counts)) p[k] = (p[k] ?? 0) + v;
  }
  if (sent.cleared) cleared = true;
  if (sent.dismissed) dismissing = true;
}

/** 아직 파일에 쓰지 못한 몫이 있는가 (저장이 미뤄졌거나 실패한 것) */
const unsaved = () => cleared || dismissing || Object.keys(pending).length > 0;
/** 이어진 저장 실패 수: 다시 예약하는 간격을 늘리고(2초 → 1분) 경고는 처음 한 번만 (권한이 깨진 PC 에서 2초마다 경고 줄이 쌓였다) */
let failStreak = 0;
const retryDelay = () => Math.min(2000 * 2 ** failStreak, 60_000);

/** 동기로 잠깐 쉰다 (저장은 읽기부터 바꿔 넣기까지 한 번에 돈다: 사이에 await 가 있으면 다른 저장이 끼었다) */
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** 이 시간이 넘은 잠금은 죽은 엔진 것 (잠금 안의 일은 작은 파일 읽고 쓰기라 몇 ms) */
const STALE_LOCK_MS = 10_000;

/** usage.json.lock 쥐기 (받은 공문 inbox.json.lock 과 같은 꼴: 고유 표지, 오래된 잠금은 옮겨 본 뒤 치움). 남이 쥐었으면 null,
 *  잠금 파일을 만들 수 없으면(권한·디스크 참·읽기 전용) 던진다: null 로 두면 "다른 엔진이 저장 중"으로 보아 0.2초마다 끝없이 다시 했다 */
function tryLock(): string | null {
  const lock = `${file()}.lock`;
  const token = `${process.pid}:${randomBytes(8).toString('hex')}`;
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(lock, token, { flag: 'wx' }); return token; } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    let seen = '';
    try {
      seen = readFileSync(lock, 'utf-8');
      if (Date.now() - statSync(lock).mtimeMs <= STALE_LOCK_MS) return null;
    } catch { continue; }
    // 옮기기는 한 엔진만 된다. 옮긴 것이 아까 본 잠금이 아니면(그새 남이 새로 쥠) 되돌려 놓는다 (link 는 덮어쓰지 않는다)
    const dead = `${lock}.${randomBytes(4).toString('hex')}`;
    try { renameSync(lock, dead); } catch { continue; }
    try { if (readFileSync(dead, 'utf-8') !== seen) linkSync(dead, lock); } catch { /* 되돌리지 못하면 그대로 */ }
    try { unlinkSync(dead); } catch { /* 다음 엔진이 다시 본다 */ }
  }
  return null;
}

function unlock(token: string): void {
  const lock = `${file()}.lock`;
  try { if (readFileSync(lock, 'utf-8') === token) unlinkSync(lock); } catch { /* 이미 없다 */ }
}

/** Windows 에서 백신·색인 프로그램이 막 쓴 파일을 잠깐 쥐면 바꿔 넣기가 실패한다 → 잠깐 쉬었다 다시 (renameRetry 의 동기판) */
function renameSyncRetry(from: string, to: string): void {
  for (let i = 0; ; i++) {
    try { renameSync(from, to); return; } catch (err) {
      if (i >= 5 || !LOCKED.test((err as NodeJS.ErrnoException).code ?? '')) throw err;
      sleepSync(60 * (i + 1));
    }
  }
}

let lastError: unknown;

/** 임시 파일에 다 쓰고 디스크에 내린다(sync). sync 없이 바꿔 넣으면 정전 때 이름만 바뀐 빈·잘린 usage.json 이 남았다(목록 파일 writeListFile 과 같은 처리) */
function writeSynced(path: string, text: string): void {
  const fd = openSync(path, 'w');
  try {
    writeFileSync(fd, text, 'utf-8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** 바꿔 넣은 폴더 항목도 디스크에 (Windows 는 폴더를 열어 sync 할 수 없어 건너뛴다) */
function syncDir(): void {
  if (process.platform === 'win32') return;
  try {
    const fd = openSync(dataDir(), 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch { /* 폴더 sync 를 못 하는 파일 시스템 */ }
}

/** 잠금을 쥐고 파일의 지금 기록에 더한 몫을 얹어 쓴다. 읽기부터 바꿔 넣기까지 모두 동기라 한 번에 끝난다:
 *  예전엔 읽은 뒤 await 로 임시 파일을 쓰는 사이 다른 엔진(MCP)이 저장하면 그 몫을 덮어 지웠다(6건이 1건).
 *  waitMs 동안 잠금을 기다리고, force 면 그래도 못 쥐었을 때 잠금 없이 쓴다(꺼지는 길: 안 쓰면 그 건수가 사라진다) */
function persist(tmp: string, waitMs: number, force: boolean): 'saved' | 'busy' | 'unreadable' | 'failed' {
  try { mkdirSync(dataDir(), { recursive: true }); } catch (err) { lastError = err; return 'failed'; }
  let token: string | null = null;
  try {
    token = tryLock();
    for (let i = 0; !token && i < waitMs / 25; i++) { sleepSync(25); token = tryLock(); }
  } catch (err) {
    // 잠금을 만들 수 없는 폴더: 저장 실패로 (간격을 늘려 다시, 경고는 한 번). 꺼지는 길(force)은 잠금 없이 써 본다
    lastError = err;
    if (!force) return 'failed';
  }
  if (!token && !force) return 'busy';
  try {
    const sent = mergeDisk();
    if (!sent) return 'unreadable';
    try {
      writeSynced(tmp, JSON.stringify(data));
      renameSyncRetry(tmp, file());
      syncDir();
      return 'saved';
    } catch (err) {
      try { rmSync(tmp, { force: true }); } catch { /* 지우지 못한 임시 파일은 둔다 */ }
      keep(sent);
      lastError = err;
      return 'failed';
    }
  } finally {
    if (token) unlock(token);
  }
}

function scheduleSave(delay = 2000): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    // 앱 엔진과 MCP 엔진이 같이 저장할 수 있다: 임시 이름이 같으면 덜 쓴 파일이 바꿔 넣어져 다음 읽기가 기록을 지웠다
    const r = persist(`${file()}.${process.pid}.tmp`, 0, false);
    if (r === 'saved') { failStreak = 0; return; }
    // 다른 엔진이 저장하는 중: 기다리며 이 엔진을 멈추지 않고 잠깐 뒤 다시
    if (r === 'busy') { scheduleSave(200); return; }
    // 파일을 잠깐 못 읽었거나 쓰지 못했다: 더한 몫은 pending 에 남으니 다시 예약한다 (안 하면 그 뒤 기록 없이 꺼질 때 사라졌다)
    if (r === 'failed' && !failStreak) logger.warn(`[usage] 저장 실패(다시 해 봅니다): ${lastError}`);
    failStreak++;
    scheduleSave(retryDelay());
  }, delay);
  saveTimer.unref();
}

/** 미뤄 둔 저장을 기다리지 않고 지금 한다. 엔진이 꺼지는 길에서 부른다 (기록 2초 안에 꺼지면 그 건수가 사라졌다).
 *  시험도 임시 폴더를 지우기 전에 부른다: 2초 뒤 저장이 지운 폴더를 다시 만들지 않게.
 *  다른 엔진의 저장(몇 ms)이 끝나기를 0.5초까지 기다린다: 앱은 끄기 3초 뒤 엔진을 죽인다 */
export function flushUsage(): void {
  if (!saveTimer && !unsaved()) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  // 꺼지는 길이라 쓰다 끊길 수 있다: 파일에 바로 쓰면 반쪽 파일이 남아 다음 시작 때 누적 기록이 통째로 사라졌다 → 옆에 다 쓴 뒤 바꿔 넣기
  if (persist(`${file()}.${process.pid}.flush.tmp`, 500, true) === 'failed') logger.warn(`[usage] 저장 실패: ${lastError}`);
}

/** 라우터가 성공한 호출마다 부른다 */
export function recordUsage(method: string, params: Params, result: unknown): void {
  const task = TASKS[method];
  if (!task) return;
  const n = task.count(params, result);
  if (!n) return;
  const d = load();
  const month = localMonth();
  const m = (d.months[month] ??= {});
  m[task.key] = (m[task.key] ?? 0) + n;
  const p = (pending[month] ??= {});
  p[task.key] = (p[task.key] ?? 0) + n;
  scheduleSave();
}

/** 이 호출 하나로 아낀 시간(분, 가정치 — 설정 impact.baselines 로 바꿈). 작업 에이전트가 결과 옆에 보인다 */
export function savedMinutes(method: string, params: Params, result: unknown): number {
  const task = TASKS[method];
  if (!task) return 0;
  const n = task.count(params, result);
  if (!n) return 0;
  const custom = getSettings().impact?.baselines ?? {};
  return n * (typeof custom[task.key] === 'number' ? custom[task.key] : task.baseline);
}

export interface UsageItem {
  key: string;
  label: string;
  unit: string;
  count: number;
  /** 손으로 할 때 1단위당 분 (가정치 — 설정에서 바꿈) */
  baseline_min: number;
  saved_min: number;
}

/** 효과 화면이 볼 기록: 파일의 지금 기록(MCP 엔진이 그사이 저장한 몫 포함)에 이 엔진이 아직 쓰지 못한 몫만 얹는다(저장과 같은 합치기).
 *  처음 읽은 기록만 보면 MCP 엔진이 센 건수가 이 엔진이 무엇을 저장하기 전까지 화면·기관 보고용 문서에 안 나왔다.
 *  읽기만 해서 잠금은 쥐지 않는다(저장은 다 쓴 뒤 바꿔 넣어 반쪽 파일을 읽지 않는다). 기록 지우기를 아직 쓰지 못했으면 파일은 지우기 전 기록이라 보지 않는다 */
function current(): UsageFile {
  const d = load();
  if (cleared) return d;
  const disk = readDisk();
  if (!disk || disk === 'busy') return d;
  // 깨진 파일: 지금 옆으로 옮기고 표지와 함께 써 둔다(화면이 되살리기를 안내한다). 다른 엔진이 저장하는 중이면 다음 읽기에
  if ('text' in disk) {
    persist(`${file()}.${process.pid}.tmp`, 0, false);
    return data ?? d;
  }
  data = withPending(disk);
  return data;
}

/** 단위별 처리 수의 단위: 문서·건은 한 건으로, 쪽·장·파일은 따로 센다(스캔 300쪽 하나가 "처리 문서 300건"이 됐다) */
const unitOf = (unit: string) => (unit === '문서' ? '건' : unit);

export function usageReport(range: 'month' | 'all' = 'month'): UsageReport {
  const d = current();
  const month = localMonth();
  const custom = getSettings().impact?.baselines ?? {};
  const sums = new Map<string, number>();
  for (const [mon, counts] of Object.entries(d.months)) {
    if (range === 'month' && mon !== month) continue;
    for (const [k, v] of Object.entries(counts)) sums.set(k, (sums.get(k) ?? 0) + v);
  }
  const seen = new Set<string>();
  const items: UsageItem[] = [];
  for (const t of Object.values(TASKS)) {
    if (seen.has(t.key)) continue;
    seen.add(t.key);
    const count = sums.get(t.key) ?? 0;
    const baseline = typeof custom[t.key] === 'number' ? custom[t.key] : t.baseline;
    items.push({ key: t.key, label: t.label, unit: t.unit, count, baseline_min: baseline, saved_min: count * baseline });
  }
  // 단위 차례는 TASKS 에 처음 나온 차례 (건 · 장 · 쪽 · 파일)
  const units = new Map<string, number>();
  for (const t of Object.values(TASKS)) if (!units.has(unitOf(t.unit))) units.set(unitOf(t.unit), 0);
  for (const i of items) units.set(unitOf(i.unit), (units.get(unitOf(i.unit)) ?? 0) + i.count);
  items.sort((a, b) => b.saved_min - a.saved_min);
  // 이번 달은 그달 1일, 기록이 이달 중간에 시작했으면(처음 씀·기록 지우기) 그날 (늘 1일이라 지운 뒤에도 "1일부터"로 보고됐다)
  const start = localDay(new Date(d.since));
  return {
    range,
    since: range === 'month' ? (start > `${month}-01` ? start : `${month}-01`) : start,
    items,
    unit_counts: [...units].filter(([, count]) => count > 0).map(([unit, count]) => ({ unit, count })),
    total_count: units.get('건') ?? 0,
    total_saved_min: items.reduce((s, i) => s + i.saved_min, 0),
    ...(d.broken ? { broken: d.broken } : {}),
  };
}

/** 깨진 기록 안내 닫기 (되살리지 않고 이대로 씀): 표지를 빼고 바로 쓴다. 옮겨 둔 깨진 파일은 그대로 둔다. 닫은 것이 없으면 false */
export function usageDismissBroken(): boolean {
  const d = current();
  if (!d.broken) return false;
  delete d.broken;
  dismissing = true;
  flushUsage();
  return true;
}

export async function usageReset(): Promise<void> {
  const now = new Date().toISOString();
  data = { version: 1, since: now, cleared_at: now, months: {} };
  pending = {};
  cleared = true;
  scheduleSave();
}

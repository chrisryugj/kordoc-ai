/** 폴더 감시 (watch_start·watch_stop·watch_list) — 새로 들어오거나 바뀐 문서를 자동 변환
 *
 * fs.watch(하위 폴더 포함) + 파일별 디바운스(쓰기가 끝나 크기가 멈출 때까지) + 감시마다 한 번에 하나씩 변환.
 * fs.watch 는 바쁠 때 이벤트를 놓치고 공유 폴더(SMB·NAS)에서는 아예 안 오기도 해서, 시작할 때 문서 목록을 기준으로 잡고
 * 주기적으로 다시 훑어 새로 생기거나 바뀐 문서를 보충한다 (훑는 데 오래 걸리면 간격을 늘림).
 * 결과는 out_dir 에 하위 폴더 구조 그대로, 같은 원본의 결과는 덮어쓴다 (감시 폴더의 거울 — 출력 규칙의 예외).
 * 덮을 자리의 파일이 앱이 마지막으로 쓴 판이 아니면(미리 있던 같은 이름 파일·사용자가 고친 결과) 백업한 뒤 덮는다 (written.ts).
 * 거울이어도 원본을 지우거나 이름을 바꾼 결과는 지우지 않는다(사용자 폴더의 파일이라). 그 원본의 기록만 다시 훑기에서 버린다.
 * 알림 `watch_event` { id, path, ok, output_path?, backup_path?, error? }. 앱이 끝날 때 전부 닫는다.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { mkdir, open, readdir, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { DocFormat } from '../../types/rpc-contract.js';
import { DEFAULT_SETTINGS, dataDir, getSettings } from '../../infra/config.js';
import { validatePath } from '../../infra/pathGuard.js';
import { sendNotification } from '../../infra/progress.js';
import { logger } from '../../infra/logger.js';
import { LOCKED } from '../../infra/rename.js';
import { errorText } from '../errors.js';
import { convert } from '../converter/index.js';
import { formatOf, isJunkName } from '../files/format.js';
import { atomicWriteFile } from '../files/io.js';
import { sameFile, stemOf, writeProblem } from '../output/index.js';
import { BACKUP_BLOCKED, flushWritten, writeResult } from './written.js';

type WatchFormat = 'md' | 'html' | 'txt';

interface Watcher {
  id: string;
  dir: string;
  out_dir: string;
  format: WatchFormat;
  processed: number;
  started_at: string;
  /** 끊겼으면 없음 (다시 훑기가 폴더가 보이면 다시 건다) */
  fsw?: FSWatcher;
  /** 폴더를 볼 수 없던 연속 횟수와 처음 못 본 시각 (네트워크 드라이브가 잠깐 끊긴 것일 수 있다) */
  misses: number;
  missSince?: number;
  timers: Map<string, NodeJS.Timeout>;
  /** 원본 경로 → 변환한 판(수정 시각·크기, verOf) (같은 판을 두 번 변환하지 않게) */
  done: Map<string, string>;
  /** 다시 훑기의 기준: 원본 경로 → 마지막으로 본 판 (시작 때 있던 문서는 변환하지 않음) */
  seen: Map<string, string>;
  /** 원본이 잠겼거나 결과를 쓸 수 없어 다시 해 볼 원본 → 알린 까닭. 같은 까닭은 한 번만 알리고, 까닭이 바뀌면 다시 알린다
   *  (읽기 전용 결과로 알린 문서가 그 뒤 백업을 못 해 막혔는데 화면에는 옛 까닭만 남았다) */
  locked: Map<string, string>;
  /** 읽었지만 결과를 쓰지 못한 글 (원본 경로 → 판·글): 다음 훑기에서는 읽지 않고 쓰기만 다시 한다 */
  unsaved: Map<string, { ver: string; text: string }>;
  /** 방금 쓸 수 없던 결과 폴더와 그 오류 (기다리는 문서마다 폴더를 다시 두드리지 않게 잠깐만 기억) */
  shut: Map<string, { at: number; err: unknown }>;
  scan?: NodeJS.Timeout;
  queue: string[];
  busy: boolean;
  /** 그만 보기·엔진 끝: 바꾸던 문서의 읽기·OCR 도 멈춘다 */
  ctrl: AbortController;
}

const watchers = new Map<string, Watcher>();
const GONE = '지켜보던 폴더를 한동안 볼 수 없어 지켜보기를 멈췄습니다. 네트워크 드라이브라면 연결을 확인하고, 폴더 이름을 바꿨거나 지웠다면 다시 골라 시작하세요.';
/** 폴더를 못 볼 때: 처음엔 firstWaitMs 뒤, 그다음부터 두 배씩 maxWaitMs 까지 늘려 다시 보고, giveUpMs 동안 계속 못 보면 멈춘다.
 *  writingMs: 바뀐 지 이만큼 안 된 문서가 끝이 없이(ZIP 끝 레코드·PDF %%EOF) 못 읽히면 쓰는 중으로 보고 알리지 않는다. 시험은 짧게 바꿔 쓴다 */
export const watchRetry = { firstWaitMs: 5000, maxWaitMs: 60_000, giveUpMs: 10 * 60_000, writingMs: 60_000 };
/** 지금 거는 중인 폴더 */
const starting = new Set<string>();
const WATCH_FORMATS = new Set<DocFormat>(['hwp', 'hwp3', 'hwpx', 'hwpml', 'pdf', 'xls', 'xlsx', 'docx', 'pptx']);
const MAX_WATCHERS = 8;
const DEBOUNCE_MS = 1500;
const RESCAN_MS = 5000;
const EXT: Record<WatchFormat, string> = { md: '.md', html: '.html', txt: '.txt' };

/** 문서의 판: 수정 시각만 보면 복사(원본 수정 시각을 지킴)로 다른 내용이 들어와도 같은 판으로 봤다 */
const verOf = (st: { mtimeMs: number; size: number }) => `${st.mtimeMs}:${st.size}`;

/** 바꾸는 중인 문서 기록: 앱 데이터 watch-converting.json, 원본 경로 → { 판, 바꾸기 시작한 횟수 }.
 *  바꾸다 엔진이 죽으면(메모리 부족·네이티브 모듈) 결과가 없어, 다시 켜질 때 화면이 다시 건 지켜보기(since)가 그 문서를 또 열어
 *  엔진을 또 죽였다(엔진 다시 켜기 고리). 바꾸기 전에 적고 끝나면(성공·실패·그만 보기) 지운다: 다시 걸 때 남아 있으면 엔진이 그 문서를
 *  바꾸다 죽은 것이다. 한 번은 다시 해 보고, 그 판으로 두 번 죽었으면 건너뛰고 알린다(고쳐 저장해 판이 바뀌면 다시 센다).
 *  건너뛴 판의 기록은 지우지 않는다: 다음 다시 걸기에도 건너뛰고, 다시 저장해 판이 바뀔 때만 새 판으로 바뀐다 */
const CONVERTING_FILE = 'watch-converting.json';
type Converting = Record<string, { ver: string; tries: number }>;
/** 이 엔진이 지금 바꾸는 문서 (제대로 끝날 때 기록에서 지운다: 앱 끄기로 멈춘 문서를 죽게 만든 문서로 세지 않게) */
const converting = new Set<string>();
export const SKIPPED_CRASH = '이 문서를 바꾸는 동안 문서 엔진이 두 번 멈춰 폴더 지켜보기에서 건너뛰었습니다. 한글에서 열어 다시 저장하면 다시 바꿔 봅니다.';

function readConverting(): Converting {
  try {
    const v = JSON.parse(readFileSync(join(dataDir(), CONVERTING_FILE), 'utf-8')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v as Record<string, { ver?: unknown; tries?: unknown }>)
      .filter(([, e]) => typeof e?.ver === 'string' && typeof e.tries === 'number')) as Converting;
  } catch {
    return {};
  }
}

/** 동기로 쓴다: 바꾸기를 시작하기 전에 디스크에 있어야 하고(곧 죽을 수 있다), 감시 여럿이 쓰는 사이에 끼지 않는다 */
function writeConverting(c: Converting): void {
  const file = join(dataDir(), CONVERTING_FILE);
  try {
    if (!Object.keys(c).length) { rmSync(file, { force: true }); return; }
    mkdirSync(dataDir(), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(c));
    renameSync(tmp, file);
  } catch (err) {
    logger.warn(`[watch] 바꾸는 중 기록을 쓰지 못함: ${errorText(err)}`);
  }
}

function markConverting(path: string, ver: string): void {
  const c = readConverting();
  c[path] = { ver, tries: c[path]?.ver === ver ? c[path].tries + 1 : 1 };
  writeConverting(c);
  converting.add(path);
}

function unmarkConverting(paths: Iterable<string>): void {
  const c = readConverting();
  let changed = false;
  for (const p of paths) {
    converting.delete(p);
    if (p in c) { delete c[p]; changed = true; }
  }
  if (changed) writeConverting(c);
}

/** 맥 자소 분리(NFD)·대소문자(Windows·macOS)를 맞춘 경로 */
const norm = (d: string) => { const n = resolve(d).normalize('NFC'); return process.platform === 'linux' ? n : n.toLowerCase(); };
/** inner 가 outer 의 하위 폴더인가 (같은 폴더는 아님) */
const within = (outer: string, inner: string) => { const r = relative(norm(outer), norm(inner)); return !!r && !r.startsWith('..') && !isAbsolute(r); };
/** 같은 폴더이거나 한쪽이 다른 쪽 안 */
const overlaps = (a: string, b: string) => sameFile(a, b) || within(a, b) || within(b, a);

const inside = (child: string, parent: string) => {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** 결과 이름 — 원래 확장자를 넣는다 (공문.hwpx·공문.pdf 가 둘 다 공문.md 가 되어 서로 덮지 않게): 공문_hwpx.md */
export function resultName(path: string, format: WatchFormat): string {
  const ext = extname(path).slice(1).toLowerCase();
  return `${stemOf(path)}${ext ? `_${ext}` : ''}${EXT[format]}`;
}

let exitHooked = false;

export function stopAllWatchers(): void {
  for (const w of watchers.values()) close(w);
  watchers.clear();
  flushWritten();
}

function close(w: Watcher): void {
  w.ctrl.abort();
  w.fsw?.close();
  clearTimeout(w.scan);
  for (const t of w.timers.values()) clearTimeout(t);
  w.timers.clear();
  w.queue.length = 0;
  w.unsaved.clear();
}

/** 결과 폴더에 쓸 수 없으면 그 오류, 쓸 수 있으면 null. 못 쓰는 폴더는 3초 동안 다시 보지 않는다 */
function shutOut(w: Watcher, dir: string): unknown {
  const hit = w.shut.get(dir);
  if (hit && Date.now() - hit.at < 3000) return hit.err;
  const err = writeProblem(dir);
  if (err) w.shut.set(dir, { at: Date.now(), err }); else w.shut.delete(dir);
  return err;
}

/** 처리한 것으로 적지 않고 다음 다시 훑기 때 또 해 본다. 알림은 까닭마다 한 번 */
function retryLater(w: Watcher, path: string, err: unknown): void {
  w.seen.delete(path);
  const error = errorText(err);
  if (w.locked.get(path) === error || !watchers.has(w.id)) return;
  w.locked.set(path, error);
  sendNotification('watch_event', { id: w.id, path, ok: false, error });
}

async function pump(w: Watcher): Promise<void> {
  if (w.busy) return;
  w.busy = true;
  try {
    for (let path = w.queue.shift(); path && watchers.has(w.id); path = w.queue.shift()) {
      const st = await stat(path).catch(() => null);
      if (!st?.isFile() || w.done.get(path) === verOf(st)) continue;
      const out = join(w.out_dir, relative(w.dir, dirname(path)), resultName(path, w.format));
      // 읽기 전에 결과를 쓸 수 있는지 본다: 결과 폴더가 읽기 전용이면 쓰기 오류를 잠긴 원본으로 보아 5초마다 문서를 처음부터 다시 읽었다
      // (1쪽 HWPX 60초에 12번, 5쪽 스캔 PDF 는 60초에 CPU 168초, 65차)
      const shut = shutOut(w, dirname(out));
      if (shut) { retryLater(w, path, shut); continue; }
      markConverting(path, verOf(st));
      try {
        // 앞 훑기에서 읽어 둔 글이 있으면(결과 파일을 다른 프로그램이 쥐어 쓰지 못함) 쓰기만 다시 한다
        const kept = w.unsaved.get(path);
        // 그만 보기를 누르면 바꾸던 문서의 읽기·OCR 도 멈춘다 (안 멈추면 큰 스캔 PDF 를 끝까지 읽었다)
        const text = kept?.ver === verOf(st) ? kept.text : (await convert({ path, format: w.format, save: false, images: false }, w.ctrl.signal)).content;
        // 바꾸는 동안 그만 보기를 눌렀으면 결과를 쓰지도 알리지도 않는다
        if (!watchers.has(w.id)) break;
        // 읽힌 문서도 쓰는 중일 수 있다: 3분의 2만 써진 PDF 는 앞쪽 쪽이 읽혀서 덜 써진 글이 결과로 나가고 성공으로 알렸다.
        // 방금 바뀌었고 끝이 없으면(또는 읽는 사이 바뀌었으면) 결과를 쓰지 않고 다음 훑기(또는 바뀜 신호)에서 다시 본다
        if (kept?.ver !== verOf(st) && await stillWriting(path, st)) { w.seen.delete(path); continue; }
        w.unsaved.set(path, { ver: verOf(st), text });
        await mkdir(dirname(out), { recursive: true });
        // 결과 파일은 같은 원본이 바뀔 때마다 덮는다: 쓰다 끊기면 앞 결과까지 잃지 않게 옆에 쓴 뒤 바꿔 넣는다.
        // 그 자리의 파일이 앱이 쓴 판이 아니면 먼저 백업한다(미리 있던 사용자의 같은 이름 파일·검토 의견을 덧붙인 결과가 말없이 사라졌다)
        const backup = await writeResult(out, text, atomicWriteFile);
        w.unsaved.delete(path);
        // 쓰는 사이(바꿔 넣은 뒤 폴더 sync) 그만 보기를 눌렀으면 알리지 않는다: 멈춘 지켜보기의 성공 알림이 늦게 왔다.
        // 백업을 남겼으면 그래도 알린다: 사용자의 파일을 .bak 으로 옮기고 덮었는데 어디에도 보이지 않았다
        if (!watchers.has(w.id)) {
          if (backup) sendNotification('watch_event', { id: w.id, path, ok: true, output_path: out, backup_path: backup });
          break;
        }
        w.done.set(path, verOf(st));
        w.locked.delete(path);
        w.processed++;
        sendNotification('watch_event', { id: w.id, path, ok: true, output_path: out, ...(backup ? { backup_path: backup } : {}) });
      } catch (err) {
        // 한글이 쥐고 있어 못 읽은 것(Windows EBUSY 등)과 결과 파일을 다른 프로그램이 쥔 것은 처리한 것으로 적지 않는다
        // 백업을 못 해 덮지 않은 것도: 읽은 글을 들고 있다가 그 파일을 옮기거나 공간이 나면 다음 훑기에서 쓴다
        if (LOCKED.test((err as NodeJS.ErrnoException).code ?? '') || (err as Error)?.message === BACKUP_BLOCKED(basename(out))) { retryLater(w, path, err); continue; }
        w.unsaved.delete(path);
        if (!w.ctrl.signal.aborted && await stillWriting(path, st)) {
          // 공유 폴더 복사·스캐너가 아직 쓰는 문서를 읽어 "손상"으로 알렸다: 알리지 않고 다음 훑기(또는 바뀜 신호)에서 다시 본다
          w.seen.delete(path);
          continue;
        } else w.done.set(path, verOf(st));
        if (!watchers.has(w.id)) break;
        sendNotification('watch_event', { id: w.id, path, ok: false, error: errorText(err) });
      } finally {
        unmarkConverting([path]);
      }
    }
  } finally {
    w.busy = false;
  }
}

const ZIP_FORMATS = new Set<DocFormat>(['hwpx', 'xlsx', 'docx', 'pptx']);
const ZIP_END = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

/** 끝까지 써진 꼴인가: ZIP 형식은 끝 레코드(뒤 22바이트+주석 64KB 안), PDF 는 끝 1KB 안의 %%EOF. 그 밖 형식은 알 수 없어 써진 것으로 본다 */
async function hasEnd(path: string, size: number): Promise<boolean> {
  const fmt = formatOf(path);
  const span = ZIP_FORMATS.has(fmt) ? 22 + 0xffff : fmt === 'pdf' ? 1024 : 0;
  if (!span) return true;
  const fh = await open(path, 'r').catch(() => null);
  if (!fh) return true;
  try {
    const len = Math.min(size, span);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    return fmt === 'pdf' ? buf.includes('%%EOF') : buf.includes(ZIP_END);
  } finally {
    await fh.close();
  }
}

/** 방금 읽어 본 문서(읽혔든 못 읽었든)가 아직 써지는 중인가: 바꾸는 사이 크기·수정 시각이 바뀌었거나, 바뀐 지 writingMs 안인데 끝이 없다.
 *  복사는 원본 수정 시각을 지키므로 바뀐 시각(ctime)도 본다 */
async function stillWriting(path: string, before: { size: number; mtimeMs: number }): Promise<boolean> {
  const now = await stat(path).catch(() => null);
  if (!now?.isFile()) return false;
  if (now.size !== before.size || now.mtimeMs !== before.mtimeMs) return true;
  if (Date.now() - Math.max(now.mtimeMs, now.ctimeMs) > watchRetry.writingMs) return false;
  return !(await hasEnd(path, now.size));
}

/** 쓰기가 끝났는지 — 0.5초 사이 크기·수정 시각이 그대로면 대기열로 */
async function settle(w: Watcher, path: string): Promise<void> {
  const a = await stat(path).catch(() => null);
  if (!a?.isFile()) return;
  await new Promise((r) => setTimeout(r, 500));
  const b = await stat(path).catch(() => null);
  if (!b || !watchers.has(w.id)) return;
  if (a.size !== b.size || a.mtimeMs !== b.mtimeMs) return schedule(w, path);
  // 빈 파일은 내려받기·복사가 이름만 먼저 만든 자리일 수 있다: 내용이 들어와 바뀔 때 다시 본다 (실패로 알리지 않는다)
  if (b.size === 0) return;
  if (w.done.get(path) === verOf(b) || w.queue.includes(path)) return;
  w.queue.push(path);
  void pump(w);
}

function schedule(w: Watcher, path: string): void {
  clearTimeout(w.timers.get(path));
  w.timers.set(path, setTimeout(() => {
    w.timers.delete(path);
    void settle(w, path);
  }, DEBOUNCE_MS));
}

/** 하위 폴더까지 감시 대상 문서와 수정 시각 (결과 폴더·임시 파일 제외) */
async function listDocs(dir: string, outDir: string, out = new Map<string, string>()): Promise<Map<string, string>> {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = join(dir, e.name);
    if (isJunkName(e.name) || inside(full, outDir)) continue;
    if (e.isDirectory()) await listDocs(full, outDir, out);
    else if (e.isFile() && WATCH_FORMATS.has(formatOf(full))) {
      const st = await stat(full).catch(() => null);
      if (st) out.set(full, verOf(st));
    }
  }
  return out;
}

/** 다시 훑기 — fs.watch 가 놓친 새 문서·바뀐 문서를 디바운스에 태운다 */
async function rescan(w: Watcher): Promise<void> {
  // 지켜보던 폴더의 이름을 바꾸거나 지우면 감시는 아무 신호 없이 죽는다(없는 폴더는 빈 폴더로 읽힌다) → 여기서 알아챈다.
  // 네트워크 드라이브가 잠깐 끊긴 것일 수도 있어 바로 멈추지 않고 간격을 늘려 다시 보다가, 오래 못 볼 때만 멈췄다고 알린다
  const st = await stat(w.dir).catch(() => null);
  if (!watchers.has(w.id)) return;
  if (!st?.isDirectory()) return missed(w);
  if (w.missSince !== undefined) {
    logger.info(`[watch] ${w.id} 폴더가 다시 보임 (${w.misses}번 못 봄)`);
    w.misses = 0;
    w.missSince = undefined;
  }
  if (!w.fsw) {
    try { attach(w); } catch (err) { logger.warn(`[watch] ${w.id} 감시 다시 걸기 실패: ${errorText(err)}`); }
  }
  const docs = await listDocs(w.dir, w.out_dir);
  for (const [path, ver] of docs) {
    if (w.seen.get(path) === ver) continue;
    w.seen.set(path, ver);
    if (!w.timers.has(path) && !w.queue.includes(path) && w.done.get(path) !== ver) schedule(w, path);
  }
  await forgetGone(w, docs);
}

/** 지웠거나 이름을 바꾼 원본의 기록(seen·done·locked, 건너뛴 문서의 watch-converting.json)을 버린다: 지켜보는 내내 쌓였다.
 *  목록에서 빠졌어도 실제로 없는(ENOENT) 것만: 하위 폴더를 잠깐 못 읽은 것이면 다시 보일 때 처음 보는 문서로 바꾸게 된다.
 *  결과 파일은 사용자 폴더의 파일이라 지우지 않는다(옮겨 쓰거나 고쳐 둔 결과일 수 있다) */
async function forgetGone(w: Watcher, docs: Map<string, string>): Promise<void> {
  const gone: string[] = [];
  // locked 도: 다시 해 보기를 기다리는 원본은 seen 에 없어, 그사이 지우면 들고 있던 문서 글(unsaved)과 알린 기록이 그만 보기까지 남았다
  for (const path of new Set([...w.seen.keys(), ...w.done.keys(), ...w.locked.keys()])) {
    if (docs.has(path) || w.timers.has(path) || w.queue.includes(path) || converting.has(path)) continue;
    const missing = await stat(path).then(() => false, (err: NodeJS.ErrnoException) => err.code === 'ENOENT');
    if (!missing) continue;
    w.seen.delete(path);
    w.done.delete(path);
    w.locked.delete(path);
    w.unsaved.delete(path);
    gone.push(path);
  }
  if (gone.length) unmarkConverting(gone);
}

/** 폴더를 못 봤다: giveUpMs 안이면 다시 볼 차례를 기다리고, 넘으면 멈추고 알린다 */
function missed(w: Watcher): void {
  w.misses++;
  w.missSince ??= Date.now();
  if (Date.now() - w.missSince < watchRetry.giveUpMs) {
    logger.warn(`[watch] ${w.id} 폴더를 볼 수 없음 (${w.misses}번째), 다시 봄`);
    return;
  }
  logger.warn(`[watch] ${w.id} 감시 중단: 폴더를 오래 볼 수 없음`);
  close(w);
  watchers.delete(w.id);
  sendNotification('watch_event', { id: w.id, path: w.dir, ok: false, error: GONE, stopped: true });
}

function scanLoop(w: Watcher, delay: number): void {
  w.scan = setTimeout(async () => {
    const t0 = Date.now();
    await rescan(w).catch((err) => logger.warn(`[watch] ${w.id} 다시 훑기 실패: ${errorText(err)}`));
    if (!watchers.has(w.id)) return;
    scanLoop(w, w.misses
      ? Math.min(watchRetry.maxWaitMs, watchRetry.firstWaitMs * 2 ** (w.misses - 1))
      : Math.max(RESCAN_MS, (Date.now() - t0) * 10));
  }, delay);
}

/** fs.watch 를 건다. 끊기면(네트워크 드라이브가 잠깐 빠짐·폴더가 사라짐) 감시는 그대로 두고 다시 훑기가 폴더가 보일 때 다시 건다 */
function attach(w: Watcher): void {
  const fsw = watch(w.dir, { recursive: true }, (_event, name) => {
    if (!name) return;
    const rel = name.toString();
    const full = join(w.dir, rel);
    if (inside(full, w.out_dir) || rel.split(/[\\/]/).some(isJunkName) || !WATCH_FORMATS.has(formatOf(full))) return;
    schedule(w, full);
  });
  fsw.on('error', (err) => {
    logger.warn(`[watch] ${w.id} 감시가 끊김, 다시 훑기로 다시 봄: ${err.message}`);
    fsw.close();
    if (w.fsw === fsw) w.fsw = undefined;
  });
  w.fsw = fsw;
}

/** since: 엔진이 다시 켜져 화면이 다시 걸 때 처음 건 시각. 그 뒤에 들어오거나 바뀐 문서 가운데 결과가 없거나 낡은 것은 바꾼다
 *  (엔진이 꺼져 있던 동안·꺼지기 직전 들어온 문서가 결과도 실패 알림도 없이 남았다).
 *  skipped: 바꾸는 동안 엔진이 두 번 멈춘 문서 (바꾸지 않고 watch_event 실패로도 알린다, 화면은 다시 걸기 알림에 싣는다) */
export async function watchStart(p: { dir: string; out_dir?: string; format?: WatchFormat; since?: string }): Promise<{ id: string; skipped?: string[] }> {
  const st = await stat(p.dir).catch(() => null);
  if (!st?.isDirectory()) throw new Error('지켜볼 폴더를 찾을 수 없습니다. 폴더를 다시 고르세요.');
  // 거는 중인 폴더도 센다: 아래에서 폴더를 훑는 동안(await) 같은 요청이 또 오면 한 폴더에 감시가 둘 걸려 문서마다 두 번 변환한다.
  // 글자열이 아니라 같은 폴더인지로: 맥 자소 분리(NFD)·대소문자만 다른 경로로 두 번 걸면 두 감시가 같은 결과 파일에 동시에 썼다
  const same = (d: string) => sameFile(d, p.dir);
  if ([...starting].some(same) || [...watchers.values()].some((w) => same(w.dir))) throw new Error('이미 지켜보는 폴더입니다.');
  // 바깥·안쪽 폴더를 함께 걸면 안쪽 폴더의 문서가 두 감시에 잡혀 두 번 변환된다.
  // 같은 폴더 판정처럼 자소 분리(NFD)·대소문자(Windows·macOS)를 맞춰 견준다
  const nested = [...starting, ...[...watchers.values()].map((w) => w.dir)].find((d) => within(d, p.dir) || within(p.dir, d));
  if (nested) throw new Error(`이미 지켜보는 폴더(${nested})와 안팎으로 겹칩니다. 바깥 폴더 하나만 지켜보면 안쪽 폴더도 같이 봅니다.`);
  if (watchers.size + starting.size >= MAX_WATCHERS) throw new Error(`폴더 지켜보기는 ${MAX_WATCHERS}곳까지 됩니다. 쓰지 않는 폴더는 그만 보기를 누르세요.`);
  starting.add(p.dir);
  try {
    return await startWatcher(p);
  } finally {
    starting.delete(p.dir);
  }
}

async function startWatcher(p: { dir: string; out_dir?: string; format?: WatchFormat; since?: string }): Promise<{ id: string; skipped?: string[] }> {
  // 사용자가 정한 출력 폴더가 있으면 그곳, 기본값(문서/KorDoc AI 결과)이면 감시 폴더 안 '변환 결과'
  // (감시는 같은 원본의 결과를 덮어쓰므로 여러 감시가 한 기본 폴더를 함께 쓰면 같은 이름끼리 덮인다)
  const configured = getSettings().convert.output_dir?.trim();
  const own = configured && configured !== DEFAULT_SETTINGS.convert.output_dir ? configured : '';
  // 결과 폴더가 지켜볼 폴더와 같거나 그 위(상위)면 들어오는 문서가 모두 결과 폴더 안이라 하나도 변환하지 못한다
  const above = (out: string) => inside(resolve(p.dir), resolve(out));
  if (p.out_dir && above(p.out_dir)) {
    throw new Error('결과를 저장할 폴더가 지켜볼 폴더와 같거나 그 바깥(위) 폴더라 들어오는 문서를 변환할 수 없습니다. 결과 폴더를 지켜볼 폴더 안이나 전혀 다른 폴더로 바꾸세요.');
  }
  // 설정의 저장 폴더가 그렇다면 이 감시만 지켜볼 폴더 안 '변환 결과' 에
  const inDir = join(p.dir, '변환 결과');
  let outDir = p.out_dir ?? (own && !above(validatePath(own)) ? validatePath(own) : inDir);
  // 두 감시의 결과 폴더가 같거나 한쪽이 다른 쪽 안이면 같은 이름 문서(공문.hwpx)의 결과가 서로 덮인다(둘 다 성공으로 알렸다):
  // 결과 폴더는 하위 폴더 구조를 그대로 따라 쓰므로 out/ 과 out/회신/ 은 "회신/공문.hwpx" 와 "공문.hwpx" 가 한 파일이 된다.
  // 고른 결과 폴더면 막고, 설정의 저장 폴더를 함께 쓰는 것이면 지켜볼 폴더 안 '변환 결과' 로 (그 안쪽 하위 폴더도 겹치므로)
  const taken = (d: string) => [...watchers.values()].some((w) => overlaps(w.out_dir, d));
  if (taken(outDir)) {
    if (p.out_dir) throw new Error('다른 폴더 지켜보기의 결과 폴더와 같거나 안팎으로 겹칩니다. 같은 이름 문서의 결과가 서로 덮이니 겹치지 않는 결과 폴더를 고르세요.');
    outDir = inDir;
    for (let n = 2; taken(outDir); n++) outDir = `${inDir} (${n})`;
  }
  await mkdir(outDir, { recursive: true });

  const id = randomUUID().slice(0, 8);
  const seen = await listDocs(p.dir, outDir);
  const sinceMs = p.since ? Date.parse(p.since) : NaN;
  /** 바꾸다 엔진을 두 번 죽인 문서 (그 판은 바꾸지 않는다) */
  const skipped: string[] = [];
  if (Number.isFinite(sinceMs)) {
    const c = readConverting();
    let dirty = false;
    for (const [path, rec] of Object.entries(c)) {
      const ver = seen.get(path);
      if (ver === undefined) {
        // 이 폴더의 문서인데 꺼진 사이 지워졌으면 기록도 지운다 (다른 폴더의 문서는 그 지켜보기 몫)
        const mine = inside(path, p.dir) && !inside(path, outDir);
        if (mine && await stat(path).then(() => false, (err: NodeJS.ErrnoException) => err.code === 'ENOENT')) { delete c[path]; dirty = true; }
        continue;
      }
      if (rec.ver !== ver) { delete c[path]; dirty = true; } // 그새 다시 저장한 판: 처음부터 센다
      // 건너뛴 판은 기록에 남긴다: 지우면 그 뒤 다른 까닭으로 엔진이 또 다시 켜질 때 결과 없는 이 문서를 처음 보는 문서로 다시 열었다.
      // 다시 저장해 판이 바뀌면 위에서(꺼진 사이) 또는 바꾸기 시작할 때(markConverting) 새 판으로 센다
      else if (rec.tries >= 2) skipped.push(path);
    }
    if (dirty) writeConverting(c);
    for (const path of [...seen.keys()]) {
      if (skipped.includes(path)) continue;
      const st = await stat(path).catch(() => null);
      // 복사는 원본 수정 시각을 지키므로 만든 시각·바뀐 시각(ctime)도 본다
      const changed = st ? Math.max(st.mtimeMs, st.birthtimeMs || 0, st.ctimeMs) : 0;
      if (!st || changed < sinceMs) continue;
      const res = await stat(join(outDir, relative(p.dir, dirname(path)), resultName(path, p.format ?? 'md'))).catch(() => null);
      // 결과가 없거나 원본보다 오래됐으면 처음 보는 문서로 둔다: 첫 다시 훑기가 바꾼다.
      // 원본 쪽 시각도 같은 셋 가운데 늦은 것으로: 꺼진 동안 수정 시각을 지킨 복사(USB)로 덮은 새 판은 수정 시각이 결과보다 일러 그대로 남았다
      if (!res || res.mtimeMs < changed) seen.delete(path);
    }
  }
  const w: Watcher = {
    // 다시 걸면 처음 건 시각을 그대로 둔다: 지금 시각으로 바꾸면 화면이 그 값을 기억해, 엔진이 연달아 또 꺼지면 첫 정지 사이 들어온 문서를 영영 안 바꿨다
    id, dir: p.dir, out_dir: outDir, format: p.format ?? 'md', processed: 0, started_at: new Date(Number.isFinite(sinceMs) ? sinceMs : Date.now()).toISOString(),
    misses: 0, timers: new Map(), done: new Map(), seen, locked: new Map(), unsaved: new Map(), shut: new Map(), queue: [], busy: false, ctrl: new AbortController(),
  };
  for (const path of skipped) w.done.set(path, seen.get(path)!);
  attach(w);
  watchers.set(id, w);
  scanLoop(w, RESCAN_MS);
  for (const path of skipped) sendNotification('watch_event', { id, path, ok: false, error: SKIPPED_CRASH });
  if (!exitHooked) {
    exitHooked = true;
    // 제대로 끝날 때(앱 끄기, exit 0)만 바꾸던 문서의 기록을 지운다. 처리 안 된 예외로 끝나면(exit 1) 그 문서가 엔진을 죽인 것일 수 있다
    process.once('exit', (code) => {
      stopAllWatchers();
      if (code === 0) unmarkConverting([...converting]);
    });
  }
  return { id, ...(skipped.length ? { skipped } : {}) };
}

export function watchStop(id: string): boolean {
  const w = watchers.get(id);
  if (!w) return false;
  close(w);
  watchers.delete(id);
  // 그만 봐도 쓴 결과의 기록은 남긴다 (다시 걸었을 때 손대지 않은 결과에 백업이 쌓이지 않게)
  flushWritten();
  return true;
}

export function watchList(): Array<{ id: string; dir: string; out_dir: string; format: string; processed: number; started_at: string }> {
  return [...watchers.values()].map(({ id, dir, out_dir, format, processed, started_at }) => ({ id, dir, out_dir, format, processed, started_at }));
}

/** 지켜보기가 쓴 결과의 기록: 앱 데이터 watch-written.json, 결과 경로 → 앱이 마지막으로 쓴 판(크기·수정 시각·내용 지문)
 *
 * 지켜보기는 같은 원본의 결과를 덮는다(거울). 그 자리의 파일이 앱이 쓴 판이 아니면(지켜보기 전부터 있던 같은 이름 파일,
 * 사용자가 검토 의견을 덧붙인 결과) 덮기 전에 백업한다: 예전엔 그냥 덮어 그 글이 백업·알림 없이 사라졌다.
 * 편집기 저장의 기록(editor-written.json, 최근 500개)과는 따로 둔다: 지켜보기는 폴더 하나에 수천 개를 써서 섞으면 편집기 기록을 밀어낸다.
 * 지켜보기를 그만둬도 기록은 남긴다(다시 걸었을 때 손대지 않은 결과에 백업이 쌓이지 않게). MAX_MARKS 를 넘으면 오래된 것부터 버린다.
 *
 * 저장은 묶어서 한다(문서마다 쓰면 수천 문서 폴더가 느려진다): 쓴 판은 메모리(pending)에 두고 2초 뒤·그만 보기·엔진 끝에 한 번에.
 * 엔진이 그 전에 죽으면 그 몫의 기록이 없어 다음에 한 번 백업한다(덮는 것보다 낫다).
 * 여러 엔진이 같은 파일을 쓸 수 있어 효과 집계(usage.json)와 같은 방식: 잠금(watch-written.json.lock)을 쥐고 파일의 지금 기록에
 * 이 엔진이 더한 몫만 얹어, 읽기부터 바꿔 넣기까지 동기로 한 번에. 깨진 기록은 잠금 안에서 `.broken-<시각>` 으로 옮기고 새로 시작한다
 * (그때는 있는 결과를 모두 모르는 판으로 보아 한 번씩 백업한다).
 */

import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { dataDir } from '../../infra/config.js';
import { logger } from '../../infra/logger.js';
import { LOCKED } from '../../infra/rename.js';
import { makeBackup, pathKey } from '../files/backup.js';

type Mark = { size: number; mtimeMs: number; sha256: string };
type Marks = Map<string, Mark>;

export const WRITTEN_FILE = 'watch-written.json';
/** 기록 상한 (결과 하나에 약 200바이트: 2만 줄이면 4MB 안팎) */
export const MAX_MARKS = 20_000;
const SAVE_AFTER_MS = 2000;
/** 이 시간이 넘은 잠금은 죽은 엔진 것 (잠금 안의 일은 파일 하나 읽고 쓰기) */
const STALE_LOCK_MS = 10_000;

const file = () => join(dataDir(), WRITTEN_FILE);
const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

/** 파일에서 읽어 둔 기록과 그때의 파일 표지(크기·수정 시각): 다른 엔진이 고쳐 쓰면 표지가 달라져 다시 읽는다 */
let disk: { stamp: string; marks: Marks } | null = null;
/** 이 엔진이 쓰고 아직 파일에 싣지 못한 몫 */
const pending: Marks = new Map();
let timer: NodeJS.Timeout | null = null;

function stampOf(): string {
  try { const st = statSync(file()); return `${st.size}:${st.mtimeMs}:${st.ino}`; } catch { return '-'; }
}

/** 기록 파일의 글 → 표. 꼴이 아니면 null (깨진 파일) */
function parse(text: string): Marks | null {
  try {
    const v = JSON.parse(text) as { files?: unknown };
    if (!v || typeof v !== 'object' || !v.files || typeof v.files !== 'object' || Array.isArray(v.files)) return null;
    const marks: Marks = new Map();
    for (const [k, m] of Object.entries(v.files as Record<string, Partial<Mark>>)) {
      if (m && typeof m.size === 'number' && typeof m.mtimeMs === 'number' && typeof m.sha256 === 'string') marks.set(k, { size: m.size, mtimeMs: m.mtimeMs, sha256: m.sha256 });
    }
    return marks;
  } catch {
    return null;
  }
}

/** 파일의 지금 기록 (보기만: 깨졌거나 못 읽으면 빈 표, 옮기기는 저장 때 잠금 안에서) */
function onDisk(): Marks {
  const stamp = stampOf();
  if (disk?.stamp === stamp) return disk.marks;
  let marks: Marks | null = null;
  if (stamp !== '-') { try { marks = parse(readFileSync(file(), 'utf-8')); } catch { /* 잠깐 못 읽음 */ } }
  disk = { stamp, marks: marks ?? new Map() };
  return disk.marks;
}

/** 그 자리의 파일이 앱(지켜보기)이 마지막으로 쓴 판인가. 크기가 같으면 내용 지문으로 가린다: 수정 시각은 견주지 않는다
 *  (내용이 앱이 쓴 그대로면 덮어도 잃는 것이 없고, 시각 눈금이 거친 USB·공유 폴더에서 덮을 때마다 백업이 쌓이지 않는다).
 *  지금 쓸 글과 내용이 같은 파일도 백업하지 않는다(덮어도 잃는 것이 없다): 기록이 없는 결과(기록을 남기지 않던 판에서 올린 PC·깨진 기록·
 *  저장 전에 죽은 엔진의 몫)를 모두 모르는 판으로 보았더니, 원본 폴더를 통째로 다시 복사하면 손대지 않은 결과마다 똑같은 .bak 이 생겼다 */
async function ours(out: string, size: number, text: string): Promise<boolean> {
  const key = pathKey(out);
  const mark = pending.get(key) ?? onDisk().get(key);
  const same = Buffer.byteLength(text) === size;
  if (mark?.size !== size && !same) return false;
  try {
    const had = sha(await readFile(out));
    return (mark?.size === size && had === mark.sha256) || (same && had === sha(text));
  } catch { return false; }
}

export const BACKUP_BLOCKED = (name: string) => `결과 폴더의 ${name} 파일은 앱이 만든 판이 아닌데(원래 있던 파일이거나 직접 고친 결과) 백업(.bak)을 만들지 못해 덮지 않았습니다. 그 파일은 그대로 있습니다. 그 파일을 다른 곳으로 옮기거나, 디스크 공간과 설정 › 저장과 연결의 백업 위치를 확인하면 다시 씁니다.`;

/** 결과를 쓴다. 그 자리에 앱이 쓴 판이 아닌 파일이 있으면 먼저 백업하고(이름 규칙은 writeWithBackup 과 같다), 백업을 못 하면 쓰지 않고 던진다.
 *  쓰기가 실패하면 이번에 만든 백업은 지운다(잠긴 결과를 다시 쓸 때마다 날짜 백업이 쌓이지 않게). 만든 백업 경로를 돌려준다 */
export async function writeResult(out: string, text: string, write: (path: string, data: string) => Promise<void>): Promise<string | undefined> {
  // 없는 것(ENOENT)만 새로 쓰는 자리로 본다: 공유 폴더가 잠깐 답하지 않은 것을 없음으로 보면 그 자리의 사용자 파일을 백업 없이 덮는다
  const st = await stat(out).catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') return null; throw err; });
  let made: string | undefined;
  if (st?.isFile() && !(await ours(out, st.size, text))) {
    // 까닭(백업 폴더 없음·디스크 참)은 makeBackup 이 파일 이름만 넣어 로그에 남긴다
    try { made = await makeBackup(out); } catch { throw new Error(BACKUP_BLOCKED(basename(out))); }
  }
  try {
    await write(out, text);
  } catch (err) {
    if (made) await rm(made, { force: true }).catch(() => undefined);
    throw err;
  }
  const now = await stat(out).catch(() => null);
  if (now) {
    const key = pathKey(out);
    pending.delete(key);
    pending.set(key, { size: now.size, mtimeMs: now.mtimeMs, sha256: sha(text) });
    if (!timer) { timer = setTimeout(() => { timer = null; save(false); }, SAVE_AFTER_MS); timer.unref(); }
  }
  return made;
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** watch-written.json.lock 쥐기 (usage.json.lock 과 같은 꼴: 고유 표지, 오래된 잠금은 옮겨 본 뒤 치움). 남이 쥐었으면 null */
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
    const dead = `${lock}.${randomBytes(4).toString('hex')}`;
    try { renameSync(lock, dead); } catch { continue; }
    try { if (readFileSync(dead, 'utf-8') !== seen) linkSync(dead, lock); } catch { /* 되돌리지 못하면 그대로 */ }
    try { unlinkSync(dead); } catch { /* 다음 엔진이 다시 본다 */ }
  }
  return null;
}

/** 잠금을 쥐고 파일의 지금 기록에 이 엔진이 더한 몫을 얹어 쓴다(읽기부터 바꿔 넣기까지 동기). 잠금이 쥐여 있으면 0.2초 뒤 다시,
 *  force(그만 보기·엔진 끝)면 0.5초 기다린 뒤 그래도 쓴다. 못 쓰면 더한 몫은 메모리에 남아 다음 저장 때 싣는다 */
function save(force: boolean): void {
  if (!pending.size) return;
  const again = (ms: number) => { if (!force && !timer) { timer = setTimeout(() => { timer = null; save(false); }, ms); timer.unref(); } };
  let token: string | null = null;
  try {
    mkdirSync(dataDir(), { recursive: true });
    token = tryLock();
    for (let i = 0; !token && force && i < 20; i++) { sleepSync(25); token = tryLock(); }
  } catch (err) {
    logger.warn(`[watch] 결과 기록 잠금을 만들지 못함: ${(err as NodeJS.ErrnoException).code ?? err}`);
    if (!force) return again(60_000);
  }
  if (!token && !force) return again(200);
  // 임시 이름은 엔진마다 하나(pid): 쓰다 꺼져 남은 것은 다음 저장이 덮는다
  const tmp = `${file()}.${process.pid}.tmp`;
  try {
    let text: string | null = null;
    try { text = readFileSync(file(), 'utf-8'); } catch (err) {
      // 없으면 처음. 잠깐 못 읽은 것이면 덮지 않고 다음에 (다른 엔진의 기록을 지우지 않게)
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return again(2000);
    }
    let marks = text === null ? new Map<string, Mark>() : parse(text);
    if (!marks) {
      const kept = `${file()}.broken-${Date.now()}`;
      try { renameSync(file(), kept); } catch { /* 못 옮겨도 새로 쓴다 */ }
      logger.warn(`[watch] 결과 기록 파일을 못 읽어 ${basename(kept)} 로 옮기고 새로 시작`);
      marks = new Map();
    }
    // 방금 쓴 것이 뒤로 가게 지우고 다시 넣는다 (넘치면 앞에서부터 버린다)
    for (const [k, m] of pending) { marks.delete(k); marks.set(k, m); }
    const keep = marks.size > MAX_MARKS ? new Map([...marks].slice(-MAX_MARKS)) : marks;
    const fd = openSync(tmp, 'w');
    try {
      writeFileSync(fd, JSON.stringify({ v: 1, files: Object.fromEntries(keep) }), 'utf-8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // Windows 에서 백신·색인 프로그램이 막 쓴 파일을 잠깐 쥐면 바꿔 넣기가 실패한다: 잠깐 쉬었다 다시 (usage.ts renameSyncRetry 와 같다)
    for (let i = 0; ; i++) {
      try { renameSync(tmp, file()); break; } catch (err) {
        if (i >= 5 || !LOCKED.test((err as NodeJS.ErrnoException).code ?? '')) throw err;
        sleepSync(60 * (i + 1));
      }
    }
    pending.clear();
    disk = { stamp: stampOf(), marks: keep };
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* 지우지 못한 임시 파일은 둔다 */ }
    logger.warn(`[watch] 결과 기록을 쓰지 못함(다시 해 봅니다): ${(err as NodeJS.ErrnoException).code ?? err}`);
    again(60_000);
  } finally {
    if (token) { try { if (readFileSync(`${file()}.lock`, 'utf-8') === token) unlinkSync(`${file()}.lock`); } catch { /* 이미 없다 */ } }
  }
}

/** 작업 흔적 지우기가 기록 파일을 지울 때 부른다: 아직 파일에 싣지 않은 몫과 읽어 둔 표를 버린다(안 버리면 다음 저장이 지운 경로를 다시 쓴다).
 *  그 뒤 그 자리의 결과는 기록 없는 판이라, 쓸 글과 내용이 다르면 한 번 백업하고 덮는다 */
export function forgetWritten(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  pending.clear();
  disk = null;
}

/** 미뤄 둔 기록 저장을 지금 한다 (그만 보기·엔진 끝. 시험도 임시 폴더를 지우기 전에 부른다) */
export function flushWritten(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  save(true);
}

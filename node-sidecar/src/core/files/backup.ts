/** 덮어쓰기 전 백업 — 편집기 저장(editor_write)·문서 수합 "같은 파일 바꾸기"(collect_gather overwrite)·write_file 덮어쓰기·
 *  저장 창에서 고른 있는 파일을 덮는 PDF로 저장·합본 PDF·서식 채우기(overwriteBacked)
 *
 * 디스크 파일이 앱이 마지막으로 쓴 판이면 그냥 덮는다(그 앞 판은 그때 이미 남겼다). 아니면(처음 덮는 파일, 그 뒤 한글·엑셀에서 고친 판)
 * 옆에 남긴다: `이름.bak` 이 없으면 그것으로(처음 원본, 다시 만들지 않는다), 있으면 날짜 붙은 `이름.YYYYMMDD-HHMMSS.bak`.
 * 앱이 쓴 판인지는 쓸 때마다 적어 두는 크기·수정 시각·내용 지문 표(앱 데이터 editor-written.json, 이름은 편집기 때 그대로)로 가른다:
 * 편집기가 열 때 받은 표(token)로 가렸더니 엔진이 다시 켜진 뒤의 저장은 백업 없이 원본을 덮었다.
 */

import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { access, copyFile, constants, link, mkdir, readFile, rm, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { dataDir, getSettings } from '../../infra/config.js';
import { serial } from '../../infra/list-file.js';
import { logger } from '../../infra/logger.js';
import { fitFileName } from '../output/index.js';
import { atomicWriteFile, READ_ONLY, tempPathIn, writeFileB64 } from './io.js';

const writtenFile = () => join(dataDir(), 'editor-written.json');
/** 경로 표의 열쇠: 한글 이름의 조합 방식(NFC·NFD)과 Windows 대소문자 차이는 같은 파일 (복구 사본 idOf 와 같은 규칙).
 *  글자열 그대로 견주면 맥에서 끌어 놓아 연(NFD) 파일을 저장 창에서 친 이름(NFC)으로 저장할 때 바깥 고침·앱이 쓴 판 확인을 건너뛰었다 */
export function pathKey(path: string): string {
  const p = resolve(path).normalize('NFC');
  return process.platform === 'win32' ? p.toLowerCase() : p;
}
type WrittenMark = { size: number; mtimeMs: number; sha256?: string };
/** 표 고치기는 하나씩 (두 저장이 겹치면 한쪽 기록이 사라져 다음 저장이 백업을 또 만든다) */
const marks = serial();

/** 경로를 받아 새로 만든 결과(PDF로 저장·합본 PDF·서식 채우기·write_file 의 새 파일)의 기록, 최근 500개. 편집기 저장·덮어쓰기의 기록과 따로 둔다:
 *  여러 파일 화면이 저장 폴더를 정해 PDF 로 바꾸면 파일마다 한 줄이라, 한 표에 섞었더니 600개를 바꾼 뒤 그 전에 편집기로 저장하던 문서의
 *  기록이 밀려나 다음 저장이 앱이 쓴 판을 날짜 백업으로 또 남겼다 */
const madeFile = () => join(dataDir(), 'results-written.json');

/** 표를 읽는다. 표에 함께 적은 표지(wiped, 열쇠는 모두 절대 경로라 겹치지 않는다)가 지금 표지와 다르면 작업 흔적을 지우기 전의 표를
 *  다른 엔진이 되쓴 것이라 없는 것으로 본다. 기록은 부가 기능이라 못 읽거나 꼴이 틀려도 빈 표다(저장을 막지 않는다) */
async function readWritten(file = writtenFile, stamp = wipedStamp()): Promise<Record<string, WrittenMark>> {
  try {
    const { wiped, ...all } = JSON.parse(await readFile(file(), 'utf-8')) as { wiped?: string };
    return (wiped ?? '') === stamp ? all as Record<string, WrittenMark> : {};
  } catch { return {}; }
}
export async function sameAsLastWritten(path: string): Promise<boolean> {
  const key = pathKey(path);
  // 두 표 어느 쪽에든 적힌 판이면 앱이 쓴 판이다 (새로 만든 뒤 덮어쓴 파일은 두 표에 다 있다)
  const marks = [(await readWritten())[key], (await readWritten(madeFile))[key]].filter((m) => m?.sha256); // 이전 버전의 기록(지문 없음)은 다음 저장에서 한 번 백업한다
  if (!marks.length) return false;
  const st = await stat(path);
  const near = marks.filter((m) => st.size === m.size && Math.abs(st.mtimeMs - m.mtimeMs) < 2);
  if (!near.length) return false;
  try {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const digest = hash.digest('hex');
    return near.some((m) => m.sha256 === digest);
  } catch {
    return false; // 내용을 확인할 수 없으면 기존 백업 절차가 덮어쓰기 가능 여부를 정한다
  }
}
/** 작업 흔적 지우기가 남기는 표지(앱 데이터 `traces-wiped`: 지운 시각과 난수뿐, 문서 이름·내용 없음). 지우기는 표를 지우기 바로 앞에 이 값을 바꾼다.
 *  기록 쓰기는 표에 이 값을 함께 적고, 표를 읽기 전과 쓴 뒤의 값이 다르면 그사이 지워진 것으로 본다: 같은 앱 데이터를 쓰는 다른 엔진(앱과 MCP)의
 *  지우기는 이 엔진의 쓰기 줄(marks)을 기다리지 않아, 읽어 둔 옛 표를 지운 뒤에 다시 써서 지운 경로가 통째로 되살아났다 (97차 k42).
 *  앞뒤의 값만 견주었더니, 되쓴 옛 표를 지운 뒤에 읽기 시작한 셋째 엔진은 알아채지 못하고 다시 썼다 → 표에 적힌 값이 다르면 읽지 않는다 (97차 k44) */
const wipedFile = (data: string) => join(data, 'traces-wiped');
export function markWiped(data = dataDir()): void {
  try {
    mkdirSync(data, { recursive: true });
    writeFileSync(wipedFile(data), `${Date.now()}:${randomBytes(6).toString('hex')}`);
  } catch { /* 표지를 못 써도 지우기는 한다 */ }
}
const wipedStamp = (): string => { try { return readFileSync(wipedFile(dataDir()), 'utf-8'); } catch { return ''; } };

/** 앱이 쓴 판으로 적는다 (덮어쓰기 백업·쪽 다듬기 사본에 다시 쓰기가 sameAsLastWritten 으로 본다) */
export function rememberWritten(path: string, bytes: Uint8Array, file = writtenFile): Promise<void> {
  return marks(async () => {
    const st = await stat(path);
    const mark: WrittenMark = { size: bytes.byteLength, mtimeMs: st.mtimeMs, sha256: createHash('sha256').update(bytes).digest('hex') };
    await mkdir(dataDir(), { recursive: true });
    let wiped = wipedStamp();
    for (let i = 0; i < 5; i++) {
      const all = await readWritten(file, wiped);
      delete all[pathKey(path)];
      all[pathKey(path)] = mark;
      // 최근 500개만
      const keep = Object.fromEntries(Object.entries(all).slice(-500));
      await atomicWriteFile(file(), JSON.stringify({ ...(wiped ? { wiped } : {}), ...keep }));
      const now = wipedStamp();
      if (now === wiped) return;
      // 읽은 뒤 다른 엔진이 작업 흔적을 지웠다: 방금 쓴 옛 표는 버리고, 지운 뒤의 표(없으면 빈 표)에 이번 줄만 얹어 다시 쓴다
      wiped = now;
    }
  });
}
/** 기록 쓰기가 끝난 틈에 한다 (작업 흔적 지우기: 도는 기록 쓰기가 읽어 둔 옛 표를, 지운 뒤에 다시 써서 지운 경로가 되살아났다) */
export const betweenMarks = <T>(fn: () => T): Promise<T> => marks(async () => fn());
/** 경로를 받아 새로 만든 결과를 앱이 쓴 판으로 적는다 (같은 이름으로 다시 저장할 때 앱이 방금 만든 판을 백업하지 않게). 기록은 madeFile 에 */
export const rememberMade = (path: string, bytes: Uint8Array): Promise<void> => rememberWritten(path, bytes, madeFile);
/** 이 PC 시각으로 "20261114-171230" */
function stamp(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

export const BACKUP_FAILED = '덮어쓰기 전에 지금 파일을 백업(.bak)하지 못해 저장하지 않았습니다. 지금 파일은 그대로 있습니다. 다른 이름으로 저장하세요.';
const BACKUP_NO_SPACE = '디스크 공간이 모자라 덮어쓰기 전 백업(.bak)을 만들지 못해 저장하지 않았습니다. 지금 파일은 그대로 있습니다. 공간을 비우거나 다른 드라이브에 다른 이름으로 저장하세요.';

/** 없던 자리에만 사본을 만든다. Windows에서는 원본이 잠겨 있으면 기존 사본이 있어도 EBUSY가 올 수 있다.
 *  임시 이름에 다 복사한 뒤 최종 이름에 붙인다(그 이름이 비어 있을 때만): 최종 이름으로 바로 복사하다 엔진이 꺼지면 반쪽 `.bak` 이
 *  "처음 원본" 자리에 남고, 다음 저장은 그 이름이 있다고 다시 만들지 않았다. 꺼져 남은 임시 파일은 다음 저장이 치운다(io sweepTemps) */
async function copyNew(from: string, to: string): Promise<boolean> {
  if (existsSync(to)) return false;
  const tmp = tempPathIn(dirname(to));
  try {
    await copyFile(from, tmp, constants.COPYFILE_EXCL);
    try {
      await link(tmp, to);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
      // 하드 링크를 못 쓰는 곳(FAT USB·일부 공유 폴더): 빈 이름에만 복사한다. 옮기기(rename)는 그사이 생긴 .bak 을 덮어
      // "있는 .bak 은 덮지 않는다"가 깨진다. 이런 곳에서는 복사 도중 꺼지면 반쪽이 남을 수 있다
      try {
        await copyFile(tmp, to, constants.COPYFILE_EXCL);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
        throw e;
      }
    }
    return true;
  } finally {
    // 이번에 만든 임시 이름만 지운다 (다른 작업의 백업은 건드리지 않는다. 링크로 붙였으면 .bak 은 그대로 남는다)
    await unlink(tmp).catch(() => undefined);
  }
}

export const BACKUP_DIR_FAILED = (dir: string) => `설정한 백업 폴더(${dir})에 백업(.bak)을 만들지 못해 저장하지 않았습니다. 지금 파일은 그대로 있습니다. 설정 › 저장과 연결에서 백업 위치를 확인하세요.`;

/** 백업을 둘 자리: 설정한 백업 폴더가 있으면 그 안에, 이름 끝에 원본 폴더 표지(폴더 경로 해시 6자리)를 붙여 다른 폴더의 같은 이름 문서와 섞이지 않게.
 *  없으면 원본 옆 원래 이름 그대로 */
function backupBase(path: string): { dir: string; tag: string; chosen?: string } {
  const chosen = getSettings().convert.backup_dir?.trim();
  if (!chosen) return { dir: dirname(path), tag: '' };
  return { dir: resolve(chosen), tag: `.${createHash('sha256').update(pathKey(dirname(path))).digest('hex').slice(0, 6)}`, chosen };
}

/** 백업 하나 만들기. 같은 초에 이미 남긴 판이 있으면 번호를 붙인다. (지켜보기 결과 덮기 core/watch/written.ts 도 같은 이름 규칙으로 쓴다) */
export async function makeBackup(path: string): Promise<string> {
  const base = backupBase(path);
  if (base.chosen) {
    // 고른 폴더가 없거나(빠진 USB·끊긴 네트워크 드라이브) 쓸 수 없으면 원본 옆으로 몰래 두지 않고 저장을 멈춘다
    try { await mkdir(base.dir, { recursive: true }); } catch { throw new Error(BACKUP_DIR_FAILED(base.chosen)); }
  }
  const failed = (code?: string) => new Error(code === 'ENOSPC' ? BACKUP_NO_SPACE : base.chosen ? BACKUP_DIR_FAILED(base.chosen) : BACKUP_FAILED);
  const bak = join(base.dir, `${basename(path)}${base.tag}.bak`);
  try {
    // 이미 있으면 처음 원본이라 두고 날짜 백업으로
    if (await copyNew(path, bak)) return bak;
  } catch (err) {
    // 이름이 길어 .bak 을 못 붙여도 날짜 백업은 한도에 맞춰 줄인 이름으로 된다
    // 로그에는 파일 이름만 (MCP 엔진의 stderr 는 AI 프로그램 로그에 남는다). 파일 오류 원문에도 전체 경로가 들어 code 만
    logger.warn(`[backup] ${basename(bak)} 를 만들지 못해 날짜 백업으로: ${(err as NodeJS.ErrnoException).code ?? err}`);
  }
  // 이름 한도(255바이트)에 맞춘다: 긴 이름에 날짜 꼬리(20바이트)를 붙이면 넘어 저장 자체가 실패했다.
  // 줄이는 것은 원래 이름(확장자 앞)뿐이고 원래 확장자·날짜는 꼬리로 남긴다: 다 붙인 뒤 줄였더니 .hwp 와 "1차·2차" 같은 이름 끝이 빠졌다
  const at = stamp();
  for (let n = 1; ; n++) {
    const tail = `${base.tag}.${at}${n === 1 ? '' : ` (${n})`}.bak`;
    const candidate = join(base.dir, fitFileName(basename(path), Buffer.byteLength(tail)) + tail);
    try {
      if (await copyNew(path, candidate)) return candidate;
    } catch (err) {
      logger.warn(`[backup] ${basename(candidate)} 도 만들지 못함: ${(err as NodeJS.ErrnoException).code ?? err}`);
      // 디스크가 찼으면 그렇다고 알린다: "다른 이름으로 저장" 만 보고 같은 디스크에 또 저장하다 실패했다
      throw failed((err as NodeJS.ErrnoException).code);
    }
  }
}

/** write 로 path 를 덮는다. 디스크 판이 앱이 쓴 판이 아니면 먼저 백업하고, 쓰기가 실패하면 이번에 만든 백업은 지운다
 *  (지금 파일이 그대로 남으니 필요 없다. 지우지 않았더니 못 쓴 채 다시 누를 때마다 날짜 백업이 하나씩 쌓였다). 만든 백업 경로를 돌려준다.
 *  always: 앱이 쓴 판이어도 남긴다(편집기로 연 뒤 앱의 다른 도구가 고친 판을 "덮어쓰기"로 덮을 때: 앱이 쓴 판이라 백업 없이 사라졌다) */
export async function writeWithBackup(path: string, bytes: Uint8Array, write: () => Promise<unknown>, backup = true, always = false): Promise<string | undefined> {
  const made = backup && existsSync(path) && (always || !(await sameAsLastWritten(path))) ? await makeBackup(path) : undefined;
  try {
    await write();
  } catch (err) {
    if (made) await rm(made, { force: true }).catch(() => undefined);
    throw err;
  }
  await rememberWritten(path, bytes).catch(() => undefined);
  return made;
}

/** write_file(RPC): 있는 파일을 덮을 때는 편집기 저장과 같은 백업 규칙을 거친다. 한글 편집기가 열리지 않은 문서의 "다른 이름으로 저장"이
 *  이 길로 쓰는데(화면 session.tsx saveTo), 저장 창에서 고른 있는 파일의 앞 판이 .bak 없이 사라졌다. 덮어쓰기가 아니면 있는 파일은 거절 그대로 */
export async function writeFileBacked(p: { path: string; data_b64: string; overwrite?: boolean }): Promise<{ path: string; backup_path?: string }> {
  if (!p.overwrite || typeof p.data_b64 !== 'string') {
    const r = await writeFileB64(p);
    // 새로 만든 파일도 앱이 쓴 판으로 적는다: 안 적으면 같은 이름으로 다시 저장할 때 앱이 방금 만든 판을 .bak 으로 남기고 알렸다
    await rememberMade(p.path, Buffer.from(p.data_b64, 'base64')).catch(() => undefined);
    return r;
  }
  const backup = await writeWithBackup(p.path, Buffer.from(p.data_b64, 'base64'), () => writeFileB64(p));
  return { path: p.path, ...(backup ? { backup_path: backup } : {}) };
}

/** 저장 창에서 고르고 바꾸기까지 확인한 있는 파일을 덮는 저장(PDF로 저장·합본 PDF·서식 채우기)의 한 길: 읽기 전용이면 그렇다고 거절하고,
 *  앱이 마지막으로 쓴 판이 아니면 앞 판을 백업한다. 바로 바꿔 넣던 때는 다른 프로그램으로 만든 같은 이름 파일의 앞 판이 백업 없이 사라졌고,
 *  읽기 전용 파일은 폴더 권한 문장("이 위치에 접근할 권한이 없습니다")으로 알렸다. 만든 백업 경로를 돌려준다 */
export async function overwriteBacked(path: string, bytes: Uint8Array): Promise<string | undefined> {
  await access(path, constants.W_OK).catch((err: NodeJS.ErrnoException) => { if (err.code === 'EACCES' || err.code === 'EPERM') throw new Error(READ_ONLY); });
  return writeWithBackup(path, bytes, () => atomicWriteFile(path, bytes));
}

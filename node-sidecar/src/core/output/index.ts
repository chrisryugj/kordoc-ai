/** 출력 경로 규칙 (계약 상단) — 저장하는 모든 호출이 이 헬퍼 하나를 쓴다.
 *
 * output_path → output_dir → 설정 출력 폴더 → 원본 옆 (원본이 없으면 문서 폴더).
 * 같은 이름이 있으면 `이름 (2).확장자` 로 피한다 — output_path 를 줬어도 기존 파일·원본은 덮어쓰지 않는다.
 * (예외: 폴더 감시는 같은 원본의 변환 결과를 갱신하므로 덮어쓴다 — core/watch)
 */

import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { rm, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { getSettings } from '../../infra/config.js';
import { insideReal, validatePath } from '../../infra/pathGuard.js';
import { outOfPair } from '../../../studio-plugin/whole-cut.mjs';

/** 확장자 뺀 파일 이름. 맥 우클릭·끌어 놓기 경로는 자소가 갈라진(NFD) 이름이라, 결과 파일이 윈도에서 깨지지 않게 완성형(NFC)으로 */
export function stemOf(path: string): string {
  const name = basename(path);
  const ext = extname(name);
  return (ext ? name.slice(0, -ext.length) : name).normalize('NFC');
}

/** 사용자 문서 폴더 (없으면 홈) */
export function documentsDir(): string {
  const docs = join(homedir(), 'Documents');
  return existsSync(docs) ? docs : homedir();
}

// 윈도 예약 이름은 확장자가 붙어도(con.2024·nul.보고) 못 쓴다
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** 문서 내용·표 값에서 온 글을 파일 이름으로 — 금지 문자 제거, 길이 제한, 윈도 예약어 회피 */
export function safeFileName(name: string, fallback = '문서'): string {
  let s = name
    // 글 방향 바꿈 글자(U+202A~202E·2066~2069·200E·200F)도: "수요조사‮slx.exe" 처럼 확장자를 숨긴 이름이 됐다
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  // 두 칸짜리 글자(확장 한자·그림 문자)의 가운데에서 자르지 않는다: 반쪽 글자는 파일 이름에서 "�" 가 된다
  // 자른 끝의 점·빈칸도 뗀다: "… 2026. 12." 처럼 자른 자리가 점 바로 뒤면 점으로 끝나는 이름이 됐다(Windows 탐색기가 못 여는 폴더)
  if (s.length > 80) s = s.slice(0, outOfPair(s, 80, -1)).replace(/[.\s]+$/, '');
  if (!s) s = fallback;
  if (RESERVED.test(s)) s = `_${s}`;
  return s;
}

/** 그 이름이 쓰였나: 끊긴 심볼릭 링크도 자리를 차지한다. existsSync 는 링크 대상을 보아 "없음"이라 하는데 wx 열기는 EEXIST 라
 *  이름 잡기(claim)가 같은 이름을 끝없이 다시 골라 엔진이 멈췄다 */
const taken = (p: string) => { try { lstatSync(p); return true; } catch { return false; } };

/** 같은 이름이 있으면 `이름 (2).확장자`, `이름 (3).확장자` … (폴더도 같은 방식) */
export function uniquePath(p: string): string {
  if (!taken(p)) return p;
  const dir = dirname(p);
  const ext = extname(p);
  const stem = basename(p, ext);
  for (let n = 2; ; n++) {
    const cand = join(dir, `${stem} (${n})${ext}`);
    if (!taken(cand)) return cand;
  }
}

/** 아직 없는 폴더 이름을 만들면서 잡는다(있으면 `이름 (2)` …). uniquePath 로 고르기만 하고 나중에 만들면, 그사이 같은 이름을 고른
 *  다른 작업과 한 폴더를 같이 쓴다 */
export function claimDir(p: string): string {
  mkdirSync(dirname(p), { recursive: true });
  for (;;) {
    const cand = uniquePath(p);
    try {
      mkdirSync(cand);
      return cand;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

/** 결과 여러 개를 담을 폴더 — 이미 있고 비어 있지 않으면 `이름 (2)` … 새 폴더 (전에 만든 결과를 덮어쓰지 않게). 만들어서 돌려준다 */
export function resultDir(dir: string) {
  mkdirSync(dirname(dir), { recursive: true });
  for (let n = 1; ; n++) {
    const path = n === 1 ? dir : join(dirname(dir), `${basename(dir)} (${n})`);
    let created = false;
    try {
      mkdirSync(path);
      created = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (!statSync(path).isDirectory() || readdirSync(path).length) continue;
    }
    // 첫 조각을 쓰기 전에도 다른 나누기 작업이 이 폴더를 고르지 못하게 한다.
    const marker = join(path, '.kordoc-split.lock');
    try {
      mkdirSync(marker);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    if (readdirSync(path).length > 1) {
      rmdirSync(marker);
      continue;
    }
    return {
      path,
      release(failed: boolean) {
        rmdirSync(marker);
        if (failed && created) {
          try { rmdirSync(path); } catch { /* 다른 파일이 생겼으면 남긴다 */ }
        }
      },
    };
  }
}

/** 여러 파일을 쓰다 멈추거나 실패했을 때 — 이번에 쓴 파일만 지우고, 폴더는 비었을 때만 지운다.
 *  남겨 두면 다시 할 때 resultDir·uniquePath 가 "(2)" 폴더로 보낸다 */
export async function dropPartial(files: string[], dir?: string): Promise<void> {
  await Promise.all(files.map((f) => rm(f, { force: true }).catch(() => {})));
  if (dir) await rmdir(dir).catch(() => {});
}

/** 나누기 결과 폴더 자리 — parent 를 주면 그 안의 name 폴더(parent 이름이 이미 name 이면 그 폴더), 없으면 저장 폴더의 name */
export function splitDirOf(parent: string | undefined, source: string, name: string): string {
  if (!parent) return join(outputDir({ source }), name);
  const p = validatePath(parent);
  return basename(p).normalize('NFC') === name.normalize('NFC') ? p : join(p, name);
}

/** 결과를 이 폴더 안에만 두는 울타리 (MCP 서버가 허용 폴더를 정해 뜬 경우). 없으면 null */
let fence: string | null = null;

/** 바깥 AI 에이전트에 허용한 폴더가 있으면 결과도 그 안에 둔다. 설정의 저장 폴더(기본: 홈의 "KorDoc AI 결과")가 허용 폴더 밖이면
 *  에이전트는 방금 만든 파일을 다시 열지 못하고(허용 폴더 밖), 그렇다고 그 폴더까지 열어 주면 앱이 다른 일로 만든 결과까지 보인다 */
export function confineOutputs(root: string | null): void {
  fence = root ? resolve(root) : null;
}

/** 울타리가 있으면 그 안의 폴더로 — 밖을 가리키는 저장 폴더는 울타리 안의 같은 이름 폴더로 바꾼다 */
function fenced(dir: string): string {
  if (!fence || insideReal(dir, fence)) return dir;
  const inner = join(fence, basename(dir) || 'KorDoc AI 결과');
  // 그 이름이 밖을 가리키는 링크면 울타리 폴더에 바로
  return insideReal(inner, fence) ? inner : fence;
}

/** 저장 폴더 자리: output_dir → 설정 출력 폴더 → 원본 옆 → 문서 폴더 (만들지 않는다) */
function outputDirPath(opts: { output_dir?: string; source?: string }): string {
  const configured = getSettings().convert.output_dir?.trim();
  return fenced(opts.output_dir
    ? validatePath(opts.output_dir)
    : configured
      ? validatePath(configured)
      : opts.source
        ? dirname(opts.source)
        : documentsDir());
}

/** 저장 폴더: output_dir → 설정 출력 폴더 → 원본 옆 → 문서 폴더. 없으면 만든다 */
export function outputDir(opts: { output_dir?: string; source?: string }): string {
  const dir = outputDirPath(opts);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 폴더를 만들고 그 안에 파일을 만들 수 있나: 못 하면 그 오류(경로는 폴더로), 되면 null */
export function writeProblem(dir: string): unknown {
  try {
    mkdirSync(dir, { recursive: true });
    const probe = join(dir, `.kordoc-w-${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
    closeSync(openSync(probe, 'wx'));
    rmSync(probe, { force: true });
    return null;
  } catch (err) {
    // 시험 파일 이름이 아니라 폴더 이름으로 알린다
    if ((err as NodeJS.ErrnoException).path) (err as NodeJS.ErrnoException).path = dir;
    return err;
  }
}

/** 일괄 작업의 저장 폴더: 원본마다 시작 전에 만들고 쓸 수 있는지 본다(폴더마다 한 번).
 *  안 보면 읽기 전용 폴더에서 파일마다 문서를 끝까지 읽은 뒤에야 권한 오류가 났고, 끝에 폴더를 다시 만들다 난 영어 오류
 *  ("EACCES … mkdir '<전체 경로>'")로 일괄 전체가 끝나 파일별 결과가 사라졌다 */
export function batchOutput(output_dir?: string) {
  const seen = new Map<string, unknown>();
  return {
    /** 이 원본의 결과를 쓸 수 없으면 그 오류, 쓸 수 있으면 null */
    problem(source: string): unknown {
      let dir: string;
      try { dir = outputDirPath({ output_dir, source }); } catch (err) { return err; }
      if (!seen.has(dir)) seen.set(dir, writeProblem(dir));
      return seen.get(dir) ?? null;
    },
    /** 응답에 실을 저장 폴더 (만들지 못하는 폴더여도 던지지 않는다) */
    dir(source?: string): string {
      try { return outputDirPath({ output_dir, source }); } catch { return output_dir ?? ''; }
    },
  };
}

/** 파일 이름 한도(macOS·Windows 255바이트 안팎)에 맞춘다 — 긴 한글 이름(84자 = 252바이트)에 "_용량줄임" 같은 뒷말을 붙이면 넘어
 *  ENAMETOOLONG 으로 실패했다. 뒷말·확장자가 남게 앞부분 뒤를 줄이고 "…" 를 넣는다. " (2)" 를 붙일 자리를 남긴다.
 *  reserve: 줄인 이름 뒤에 부른 쪽이 더 붙일 바이트 (날짜 백업의 ".날짜.bak": 붙인 뒤에 줄이면 꼬리 16자가 날짜로 채워져 원래 확장자와 이름 끝이 빠졌다) */
const NAME_MAX_BYTES = 240;
export function fitFileName(name: string, reserve = 0): string {
  const max = NAME_MAX_BYTES - reserve;
  if (Buffer.byteLength(name) <= max) return name;
  const ext = extname(name);
  const chars = [...name.slice(0, name.length - ext.length)];
  const tail = chars.slice(-16).join('');
  let head = chars.slice(0, -16);
  while (head.length && Buffer.byteLength(`${head.join('')}…${tail}${ext}`) > max) head = head.slice(0, -1);
  return `${head.join('')}…${tail}${ext}`;
}

/** 같은 파일인가 — 맥은 끌어 놓은 원본 이름이 자소가 갈라진 꼴(NFD), 저장 창에서 친 이름이 완성형(NFC)이라 글자열로는 다른 파일로 보였다
 *  (원본 자리 덮어쓰기 막기가 빗나가 빈 양식·합칠 원본을 결과로 덮었다). 둘 다 있으면 파일 번호(dev·ino)로, 아니면 NFC·대소문자를 맞춰 견준다 */
export function sameFile(a: string, b: string): boolean {
  try {
    const ia = fileId(a), ib = fileId(b);
    if (ia && ib) return ia === ib;
  } catch { /* 없는 경로: 글자로 견준다 */ }
  const norm = (p: string) => resolve(p).normalize('NFC').toLowerCase();
  return norm(a) === norm(b);
}

/** 같은 파일을 가리는 파일 번호(dev·ino) 표지. 번호를 모르면 undefined, 없는 경로면 던진다.
 *  Windows 는 파일 번호가 없는 파일 시스템(일부 공유 폴더·가상 드라이브)에서 ino 를 0 으로 준다: 0 끼리 견주면 그 드라이브의 모든 파일이
 *  같은 파일이 됐다(다른 폴더를 "이미 지켜보는 폴더"로, 다른 이름으로 저장을 "다른 프로그램에서 고친 파일"로 거절).
 *  번호는 bigint 로 읽는다: NTFS 번호는 위 16비트가 그 자리를 다시 쓴 횟수라 2^53 을 넘고, number 로는 아래 자리가 뭉개져 이웃 파일과 같아진다 */
export function fileId(path: string): string | undefined {
  const st = statSync(path, { bigint: true });
  return st.ino === 0n ? undefined : `${st.dev}:${st.ino}`;
}

/** 아직 없는 이름 — claim 이면 빈 파일로 그 자리를 잡는다(wx, 있으면 다음 번호). 이름을 정한 뒤 오래 걸리는 일(합치기·가리기)을 하는 곳에서
 *  같은 이름을 고른 두 작업이 겹치면 뒤 작업이 앞 결과를 덮고 둘 다 성공으로 알렸다. 일이 실패하면 부른 쪽이 그 빈 파일을 지운다 */
function freePath(p: string, claim?: boolean): string {
  for (;;) {
    const cand = uniquePath(p);
    if (!claim) return cand;
    try {
      closeSync(openSync(cand, 'wx'));
      return cand;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

/** 저장 파일 경로 — name 은 `이름.확장자` (safeFileName 을 거친 것) */
export function outputFile(opts: { output_path?: string; output_dir?: string; source?: string; name: string; overwrite?: boolean; claim?: boolean }): string {
  if (opts.output_path) {
    const p = validatePath(opts.output_path);
    mkdirSync(dirname(p), { recursive: true });
    // overwrite: 사용자가 저장 창에서 고르고 바꾸기까지 확인한 경로. 그 밖에는 있는 파일을 지키려고 (2) 를 붙인다.
    // 새로 만드는 이름은 완성형(NFC)으로: 화면이 맥 원본 이름(NFD)을 따서 지은 결과 이름이 Windows 에서 자소가 풀려 보였다.
    // 이름 한도에도 맞춘다: 화면이 원본 이름에 뒷말을 붙여 지은 경로("긴 이름 신구대조표.hwpx")가 255바이트를 넘어 저장이 실패했다
    return opts.overwrite ? p : freePath(join(dirname(p), fitFileName(basename(p).normalize('NFC'))), opts.claim);
  }
  return freePath(join(outputDir(opts), fitFileName(opts.name.normalize('NFC'))), opts.claim);
}

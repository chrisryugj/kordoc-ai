/** 내장 한글 편집기의 열기·저장 (editor_open·editor_write).
 *
 * 열 때 원본 바이트를 표(token)로 간직했다가, HWP 로 저장할 때 rhwp 0.8.7 이 빠뜨리는 것을 원본에서 메운다(fixups.ts:
 * 구역 끝 묶음·필드 글자 종류·새 탭 폭). 덮기 전 백업(`.bak`·날짜 백업)은 files/backup 이 정한다(편집기가 쓴 판이면 안 만듦).
 * 변경 추적 문서(FileHeader 0x4000)는 보정하지 않고 알리기만 한다: rhwp 는 본문(BodyText) 대신 검토 기록이 섞인 화면용
 * 본문(ViewText)을 읽어, 저장하면 그 모양이 본문이 되고 추적 기록은 남지 않는다. 원본 BodyText 기준 보정을 섞으면 안 된다.
 * 되살리기(recover)는 복구 사본 바이트를 주고 원본 지문이 맞을 때만 그 파일로 보정한다.
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { logger } from '../../infra/logger.js';
import { basename } from 'node:path';
import { pathKey, writeWithBackup } from '../files/backup.js';
import { readFileChecked, writeFileB64 } from '../files/io.js';
import { fileId } from '../output/index.js';
import { recoveryBase, recoveryBytes } from '../recovery/index.js';
import { loadRhwp } from '../render/rhwp.js';
import { registerJob, runJob } from '../../infra/worker.js';
import { fillTabWidths, hasZeroWidthTabs, restoreFieldKinds, restoreSectionTails, type Caret } from './fixups.js';
import { headerFlags, isHwp5, readHwp5, writeHwp5 } from './hwp5.js';

interface OpenedDoc {
  /** 원본 HWP 바이트 (보정 기준). HWPX·원본 없음·변경 추적 문서는 null */
  original: Uint8Array | null;
  /** 편집기에 다른 문서를 열어 원본 바이트를 놓았다: 이 표로 HWP 를 저장하면 표를 다시 받게 한다 */
  released?: boolean;
  /** 연 파일·이 편집기가 쓴 파일마다 그때 디스크의 크기·수정 시각 (다른 프로그램이 그 뒤 고쳐 저장했는지 본다).
   *  다른 이름으로 저장한 파일도 적어 둔다: 처음 연 경로만 보면 새 파일을 한/글에서 고친 판을 묻지 않고 덮었다.
   *  열쇠는 pathKey (연 경로와 저장 경로의 글자 꼴(NFD·NFC)이 달라도 같은 파일) */
  files: Map<string, Disk>;
}
/** size -1: 크기를 모른다(엔진이 다시 켜지기 전 앱이 본 수정 시각만 안다). sha256: 내용 지문(크기·수정 시각이 같은 바깥 고침을 가린다) */
type Disk = { size: number; mtimeMs: number; sha256?: string };
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
/** 디스크 파일이 그때(known)와 다른가: 크기·수정 시각이 같으면 내용 지문까지 */
async function changedSince(path: string, known: Disk): Promise<boolean> {
  const now = diskOf(path);
  if (!now) return false;
  if (now.size !== known.size || Math.abs(now.mtimeMs - known.mtimeMs) >= 2) return true;
  if (!known.sha256) return false;
  try { return sha(await readFile(path)) !== known.sha256; } catch { return false; }
}

/** 편집기로 연 뒤 다른 프로그램이 고쳐 저장한 파일 — 화면이 이 문장을 보고 덮어쓸지 묻는다 */
export const CHANGED_OUTSIDE = '편집기로 연 뒤 다른 프로그램에서 고쳐 저장한 파일입니다. 덮어쓰면 그 판은 백업으로만 남습니다. 다른 이름으로 저장하거나, 덮어쓰기를 골라 다시 저장하세요.';
const diskOf = (path: string) => { try { const st = statSync(path); return { path: pathKey(path), size: st.size, mtimeMs: st.mtimeMs }; } catch { return undefined; } };

/** 표에 적힌 그 파일의 기록. 경로 글자가 달라도 같은 파일이면 찾는다(파일 번호 dev·ino): 맥에서 저장 창에 대소문자만 다르게 친 이름,
 *  바로 가기(심볼릭 링크)로 열고 진짜 경로로 저장하거나 그 반대. 글자로만 찾았더니 처음 쓰는 파일로 보아 바깥 고침을 묻지 않고 덮었다.
 *  alias: 다른 글자로 적혀 있던 열쇠 (쓴 뒤 지운다: 옛 크기·수정 시각이 남으면 그 글자로 다시 저장할 때 바깥 고침으로 잘못 본다) */
function knownDisk(doc: OpenedDoc | undefined, path: string): { known?: Disk; alias?: string } {
  if (!doc) return {};
  const direct = doc.files.get(pathKey(path));
  if (direct) return { known: direct };
  // 파일 번호를 모르는 드라이브(Windows 의 일부 공유 폴더·가상 드라이브는 0 을 준다)에서는 글자로 찾은 것만 믿는다 (output fileId)
  let at: string | undefined;
  try { at = fileId(path); } catch { return {}; }
  if (!at) return {};
  for (const [key, disk] of doc.files) {
    try {
      if (fileId(key) === at) return { known: disk, alias: key };
    } catch { /* 그 경로는 이제 없다 */ }
  }
  return {};
}

/** 편집기에 연 문서마다 하나. 편집기는 한 번에 한 문서라 몇 개만 남긴다 */
const opened = new Map<string, OpenedDoc>();
const KEEP = 8;
const TRACKED = 0x4000;

export const EDITOR_REOPEN_NEEDED = '편집기 엔진이 다시 시작돼 이 문서의 저장 보정 정보가 없어졌습니다. 원본을 지키려고 저장하지 않았습니다. 잠시 뒤 다시 저장하세요. 같은 알림이 또 나오면 HWPX로 저장하세요.';
/** 표가 없는 HWPX 를 있는 파일에 쓰려 함. 화면은 두 문장의 앞머리("편집기 엔진이 다시 시작돼")를 보고 표를 다시 받아 한 번 더 저장한다 */
export const EDITOR_RECHECK_NEEDED = '편집기 엔진이 다시 시작돼 이 문서를 연 뒤 다른 프로그램에서 고쳤는지 확인하지 못해 저장하지 않았습니다. 다시 저장하세요. 같은 알림이 또 나오면 다른 이름으로 저장하세요.';
export const RECOVERY_GONE = '되살릴 사본이 없습니다. 이미 저장했거나 버린 문서입니다. 문서를 그냥 여세요.';

/** 바이트가 말하는 형식의 이름 (ZIP → .hwpx, 복합 문서 → .hwp, 그 밖은 그대로) */
export function nameByBytes(name: string, bytes: Uint8Array): string {
  const ext = bytes[0] === 0x50 && bytes[1] === 0x4b ? '.hwpx' : isHwp5(bytes) ? '.hwp' : '';
  if (!ext || name.toLowerCase().endsWith(ext)) return name;
  return name.replace(/\.[^.\\/]*$/, '') + ext;
}

/** withBytes false: 표(token)만 다시 받는다 (엔진이 다시 켜진 뒤·저장 거절 뒤). data_b64 는 빈 글자: 96MB 문서면 응답 한 줄이 128MB 였다 */
export async function editorOpen(path: string, recover = false, expectMtime?: number, withBytes = true, expectSha?: string): Promise<{ data_b64: string; name: string; size: number; token: string; tracked: boolean; mtime_ms?: number; sha256: string }> {
  // 엔진이 다시 켜져 표를 다시 받는 경우: 그사이 바깥(한/글)에서 고친 판을 새 원본으로 잡으면 바깥 고침을 묻지 않고 덮었다.
  // 거절하면 HWP 는 세션 내내 "잠시 뒤 다시 저장하세요"로 실패했다 → 앱이 알던 수정 시각을 적은 표를 주어 다음 저장이 평소처럼 묻게 한다
  const copy = recover ? recoveryBytes(path) : null;
  if (recover && !copy) throw new Error(RECOVERY_GONE);
  let original: Buffer | null = null;
  let tracked = false;
  try {
    // 바이트로 바로 읽는다: base64 로 읽어 되돌리면 같은 문서가 글자열·바이트로 한 벌씩 더 생겼다
    original = (await readFileChecked(path)).data;
    tracked = isHwp5(original) && (headerFlags(original) & TRACKED) !== 0;
  } catch (err) {
    if (!copy) throw err;
    logger.warn(`[recovery] 원본의 저장 보정 정보를 읽지 못해 사본으로 엽니다: ${err}`);
    original = null;
  }
  const token = randomUUID();
  const files = new Map<string, Disk>();
  const at = diskOf(path);
  const diskSha = original ? sha(original) : undefined;
  const copySha = copy ? sha(copy) : undefined;
  // 원본이 바뀌었거나 옛 사본이면 새 원본의 바탕쪽·메모가 섞이지 않게 한다.
  // 다시 켤 때도 같은 판을 요구한다. 지문 없는 옛 사본의 기준은 사본 자체다.
  const sha256 = copySha ? recoveryBase(path, copySha) ?? copySha : expectSha ?? diskSha!;
  const outside = diskSha !== sha256 || (expectMtime !== undefined && (!at || Math.abs(at.mtimeMs - expectMtime) >= 2));
  if (outside) files.set(pathKey(path), { size: -1, mtimeMs: expectMtime ?? 0 });
  else if (at) files.set(at.path, { ...at, sha256: diskSha });
  // 편집기는 한 번에 한 문서: 앞 문서들의 원본 바이트는 놓는다(101MB 문서 8개를 차례로 열면 809MB 를 쥐고 있었다).
  // 바깥 고침 확인 기록(files)은 남긴다. 놓은 표로 HWP 를 저장하면 EDITOR_REOPEN_NEEDED → 화면이 표를 다시 받아 저장한다(PDF 가져오기 취소로 앞 문서에 돌아온 때)
  for (const d of opened.values()) if (d.original) { d.original = null; d.released = true; }
  // 바깥에서 고친 판은 저장 보정 기준으로 쓰지 않는다(그쪽 메모·바탕쪽이 우리 저장본에 섞인다)
  opened.set(token, { original: original && isHwp5(original) && !tracked && !outside ? original : null, files });
  while (opened.size > KEEP) opened.delete(opened.keys().next().value!);
  const shown = (copy ?? original)!;
  return {
    // 한 번만 바꾼다 (Buffer.from(바이트) 는 복사본을 하나 더 만든다)
    data_b64: withBytes ? Buffer.from(shown.buffer, shown.byteOffset, shown.byteLength).toString('base64') : '',
    // 복구 사본은 편집기가 내보낸 한글 문서다. PDF 를 가져와 고치던 문서면 원본 이름이 .pdf 라,
    // 그 이름으로 주면 편집기가 PDF 가져오기 창을 띄워 사본(HWPX)을 PDF 로 읽으려다 실패한다: 바이트에 맞는 확장자로
    name: copy ? nameByBytes(basename(path), copy) : basename(path),
    size: shown.length,
    token,
    tracked: !outside && tracked,
    sha256,
    ...(at ? { mtime_ms: at.mtimeMs } : {}),
  };
}

type Fixed = { bytes: Uint8Array; lost: boolean };

// 새 탭 폭을 재려면 저장본을 rhwp 로 연다. 큰 문서는 여는 동안 엔진(ping·취소·다른 작업)을 멈추고 WASM 메모리도 돌려주지 않아
// 작업자에서 한다 (render/rhwp.ts 와 같은 까닭)
registerJob('hwp-fix', ({ saved, original }: { saved: Uint8Array; original: Uint8Array }) => fixHere(saved, original, true));

/** 저장본 HWP 를 원본 기준으로 보정 — 바꾼 게 없으면 받은 바이트 그대로. lost: 구역 수가 달라 되붙이지 못한 묶음 */
export async function fixHwp(saved: Uint8Array, original: Uint8Array): Promise<Fixed> {
  return (await fixHere(saved, original, false)) ?? runJob<Fixed>('hwp-fix', { saved, original }).result;
}

/** measure 가 false 면 탭 폭을 재야 할 때 null (작업자에서 다시 한다) */
async function fixHere(saved: Uint8Array, original: Uint8Array, measure: boolean): Promise<Fixed | null> {
  const out = readHwp5(saved);
  const orig = readHwp5(original);
  const changed = new Map<string, Buffer>();
  const { lost } = restoreSectionTails(orig, out, changed);
  restoreFieldKinds(orig, out, changed);
  if (!hasZeroWidthTabs(out, changed)) return { bytes: changed.size ? writeHwp5(out, changed) : saved, lost };
  if (!measure) return null;
  // 새 탭 폭은 저장본을 엔진으로 열어 조판 결과에서 잰다
  const rhwp = await loadRhwp();
  const doc = new rhwp.HwpDocument(saved) as unknown as {
    getCursorRect(s: number, p: number, o: number): string;
    getTextRange(s: number, p: number, o: number, n: number): string;
    getParagraphLength(s: number, p: number): number;
    textToLogicalOffset(s: number, p: number, o: number): number;
    free?(): void;
  };
  try {
    fillTabWidths(out, changed, (s, p, o) => {
      try { return JSON.parse(doc.getCursorRect(s, p, o)) as Caret; } catch { return null; }
    }, (s, p) => {
      try { const n = doc.getParagraphLength(s, p); return n ? doc.getTextRange(s, p, 0, n) : ''; } catch { return ''; }
    }, (s, p, o) => {
      try { return doc.textToLogicalOffset(s, p, o); } catch { return o; }
    });
  } finally {
    doc.free?.();
  }
  return { bytes: changed.size ? writeHwp5(out, changed) : saved, lost };
}

export async function editorWrite(p: { path: string; data_b64: string; token?: string; overwrite?: boolean; backup?: boolean; force?: boolean }): Promise<{ path: string; backup_path?: string; tails_lost?: boolean; mtime_ms?: number; sha256: string }> {
  if (typeof p.data_b64 !== 'string' || !p.data_b64) throw new Error('저장할 내용이 없습니다.');
  let bytes: Uint8Array = Buffer.from(p.data_b64, 'base64');
  const hwp = /\.hwp$/i.test(p.path);
  // 이름이 약속한 형식의 바이트인지 — 사용자 파일을 다른 형식으로 덮지 않는다
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (/\.hwpx?$/i.test(p.path) && !(hwp ? isHwp5(bytes) : zip)) {
    throw new Error(`${hwp ? 'HWP' : 'HWPX'} 형식이 아닌 내용을 ${hwp ? '.hwp' : '.hwpx'} 파일로 저장하려 했습니다. 확장자를 맞춰 다시 저장하세요.`);
  }
  const doc = p.token ? opened.get(p.token) : undefined;
  // 열 때 받은 표가 없다 = 엔진이 다시 켜졌다. 보정 없이 쓰면 메모·바탕쪽이 빠진 HWP 가 원본 자리에 남는다 (원본 바이트를 놓은 표도 같다)
  if (p.token && hwp && (!doc || doc.released)) throw new Error(EDITOR_REOPEN_NEEDED);
  // HWPX 도 있는 파일에 쓸 때는 거절한다: 표가 없으면 그사이 바깥에서 고친 판을 묻지 않고 덮었다(다시 켜질 때 표 다시 받기가 한 번 실패한 세션).
  // 화면이 editor_open(expect_mtime_ms)으로 새 표를 받아 한 번 더 저장하고, 그 표가 바깥 고침을 묻는다. 없는 이름에 새로 쓰는 것은 그대로
  if (p.token && !doc && existsSync(p.path)) throw new Error(EDITOR_RECHECK_NEEDED);
  // 연(또는 이 편집기가 쓴) 파일에 다시 쓰는데 그사이 다른 프로그램(한/글)이 고쳐 저장했다: 묻지 않고 덮으면 그쪽 고침이 .bak 에만 남았다.
  // 앱의 다른 도구(문서 편집 자동 저장 등)가 쓴 판도 묻는다: 앱 어디서든 쓴 판이면 넘기던 때는 그 고침이 백업도 없이 사라졌다
  const { known, alias } = knownDisk(doc, p.path);
  const outside = !!known && (await changedSince(p.path, known));
  if (!p.force && outside) throw new Error(CHANGED_OUTSIDE);
  let lost = false;
  if (doc?.original && hwp) {
    const r = await fixHwp(bytes, doc.original);
    bytes = r.bytes;
    lost = r.lost;
  }
  // 백업은 열 때 받은 표가 없어도(엔진이 다시 켜짐) 편집기가 쓴 판 기록으로 가린다
  const data_b64 = Buffer.from(bytes).toString('base64');
  // 바깥에서 고친 판을 덮어쓰기로 덮을 때는 늘 백업한다: 앱의 다른 도구(문서 편집 자동 저장)가 쓴 판은 "앱이 쓴 판"이라 백업 없이 사라졌다
  const backup = await writeWithBackup(p.path, bytes, () => writeFileB64({ path: p.path, data_b64, overwrite: p.overwrite }), p.backup !== false, outside);
  // 이제 디스크의 판은 앱이 쓴 것: 다음 저장은 이것과 견준다
  const written = diskOf(p.path);
  const sha256 = sha(bytes);
  if (doc && written) {
    if (alias) doc.files.delete(alias);
    doc.files.set(written.path, { ...written, sha256 });
  }
  return { path: p.path, sha256, ...(backup ? { backup_path: backup } : {}), ...(lost ? { tails_lost: true } : {}), ...(written ? { mtime_ms: written.mtimeMs } : {}) };
}

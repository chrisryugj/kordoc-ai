/** 바이트 저장·읽기 (write_file·read_file_b64) — 편집기 내보내기 등. 확장자 허용 목록 + 크기 상한 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, copyFile, link, lstat, mkdir, open, readdir, readFile, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { renameRetry } from '../../infra/rename.js';
import { winTool } from '../../infra/win-tools.js';
import { showFieldGuides } from '../render/guides.js';

const MAX_BYTES = 200 * 1024 * 1024;
const WRITE_EXT = new Set(['.hwp', '.hwpx', '.hml', '.pdf', '.md', '.txt', '.html', '.csv', '.xlsx', '.png']);
const READ_EXT = new Set([...WRITE_EXT, '.hwpml', '.docx', '.xls', '.pptx', '.jpg', '.jpeg', '.webp', '.json']);

function checkExt(path: string, allowed: Set<string>, verb: string): void {
  const ext = extname(path).toLowerCase();
  if (!allowed.has(ext)) throw new Error(`${ext || '확장자 없는'} 파일은 ${verb} 수 없습니다. 허용: ${[...allowed].join(' ')}`);
}

/** 같은 폴더에 쓰는 임시 파일 이름. 엔진이 쓰다 꺼지면(멈춤 감시의 다시 켜기·앱 끄기 3초 뒤 죽이기·정전) 사용자 폴더에 남는다 */
export const tempPathIn = (dir: string) => join(dir, `.kordoc-${randomUUID()}.tmp`);
const TEMP_NAME = /^\.kordoc-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
/** 이만큼 지난 임시 파일만 치운다: 다른 엔진(MCP 엔진·다시 켜진 앱 엔진)이 지금 쓰는 것은 건드리지 않게 */
const STALE_TEMP_MS = 60 * 60_000;

/** 폴더마다 마지막으로 치운 때: 한 폴더는 한 시간에 한 번만 훑는다 (일괄 작업이 같은 폴더에 수백 개를 쓸 때 쓸 때마다 폴더 전체를 읽지 않게) */
const swept = new Map<string, number>();

/** 그 폴더에 남은 우리 임시 파일(한 시간 넘은 것)을 하나씩 지운다. 저장하며 부른다: 꺼진 엔진이 남긴 것을 치울 곳이 따로 없었다.
 *  ref: 그 폴더 쪽 시계의 지금(방금 쓴 우리 임시 파일의 수정 시각). 이 PC 시계로 재면 파일 서버 시계가 한 시간 넘게 늦을 때 다른 저장이 지금 쓰는 것을 지운다 */
export async function sweepTemps(dir: string, ref: number): Promise<void> {
  const now = Date.now();
  if (now - (swept.get(dir) ?? -Infinity) < STALE_TEMP_MS) return;
  swept.set(dir, now);
  const cut = ref - STALE_TEMP_MS;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!TEMP_NAME.test(name)) continue;
    const p = join(dir, name);
    try {
      const st = await lstat(p);
      if (st.isFile() && st.mtimeMs < cut) await unlink(p);
    } catch { /* 그새 지워졌거나 잠김: 다음 저장 때 */ }
  }
}

/** Windows 숨김 속성 켜기·끄기. 된 것만 true (막힌 PC 면 false: 숨기지 못해도 저장은 한다) */
function setHidden(path: string, on: boolean): Promise<boolean> {
  return new Promise((res) => {
    execFile(winTool('attrib'), [on ? '+h' : '-h', path], { windowsHide: true, timeout: 15_000 }, (err) => res(!err));
  });
}
/** 숨길 크기: 쓰는 데 시간이 걸려 그사이 꺼질 수 있는 파일만 (작은 앱 데이터 파일마다 attrib 을 두 번 띄우지 않게) */
const HIDE_FROM_BYTES = 1024 * 1024;
const UNHIDE_FAILED = '저장할 내용을 다 썼지만 임시 파일의 숨김 속성을 풀지 못해 바꿔 넣지 않았습니다. 지금 파일은 그대로 있습니다. 다시 저장하세요.';

/** 옆에 다 쓴 뒤 바꿔 넣는다 — 제자리로 쓰다 끊기면(매핑 드라이브 끊김·디스크 참) 원래 파일까지 잃는다. 임시 이름은 호출마다 달라
 *  같은 파일을 잇달아 저장해도(검토 받기 → PDF 로 저장) 두 쓰기가 한 임시 파일에 섞이지 않는다. 못 바꿔 넣으면 임시 파일을 남기지 않는다.
 *  임시 이름은 파일 이름에 꼬리로 붙이지 않고 짧게 따로 짓는다: 한도에 맞춘 긴 이름(240바이트)에 19바이트를 붙이면 255바이트를 넘어
 *  저장이 실패했다(SMB NAS 등). 덮는 파일의 권한(0600 등)은 그대로 두고, 심볼릭 링크면 가리키는 파일 자리에 쓴다(링크가 일반 파일이 되지 않게).
 *  쓰는 도중 엔진이 죽으면 임시 파일이 남는다: 바꿔 넣기 전에 그 폴더의 한 시간 넘은 것을 치우고, Windows 는 큰 파일을 쓰는 동안 숨겨 둔다
 *  (바꿔 넣기·링크는 속성을 그대로 가져가 문서가 숨은 파일이 되므로 다 쓴 뒤 푼다) */
export async function atomicWriteFile(path: string, data: Uint8Array | string, overwrite = true): Promise<void> {
  const symlink = overwrite && await lstat(path).then((s) => s.isSymbolicLink(), () => false);
  const target = symlink ? await realpath(path).catch(() => path) : path;
  const mode = overwrite ? await stat(target).then((s) => s.mode & 0o777, () => undefined) : undefined;
  const tmp = tempPathIn(dirname(target));
  try {
    // 다 쓴 임시 파일은 디스크에 내린(sync) 뒤 바꿔 넣는다: sync 없이 바꿔 넣으면 정전·강제 종료 때 이름만 바뀐 0바이트·반쪽 문서가
    // 남아 원래 문서까지 잃는다(목록 파일 writeListFile 과 같은 처리)
    if (process.platform === 'win32' && Buffer.byteLength(data) >= HIDE_FROM_BYTES) {
      const fh = await open(tmp, 'wx', mode);
      let hidden = false;
      try {
        hidden = await setHidden(tmp, true);
        await fh.writeFile(data);
        await fh.sync();
      } finally {
        await fh.close();
      }
      if (hidden && !(await setHidden(tmp, false))) throw new Error(UNHIDE_FAILED);
    } else {
      await writeFile(tmp, data, mode === undefined ? undefined : { mode });
      const fh = await open(tmp, 'r+');
      try {
        await fh.sync();
      } finally {
        await fh.close();
      }
    }
    // 만들 때 준 권한은 umask 가 깎는다 (0664 → 0644)
    if (mode !== undefined) await chmod(tmp, mode);
    await stat(tmp).then((s) => sweepTemps(dirname(target), s.mtimeMs), () => undefined);
    if (overwrite) {
      await renameRetry(tmp, target);
    } else {
      // 완성된 파일을 빈 이름에만 붙인다. 하드 링크를 지원하지 않는 공유 폴더·USB에서도 기존 파일을 보호한다.
      try {
        await link(tmp, target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
        await copyFile(tmp, target, constants.COPYFILE_EXCL);
      }
      await rm(tmp, { force: true }).catch(() => undefined);
    }
  } catch (err) {
    // 바꿔치기를 못 하면(파일이 한글에서 열려 있음 등) 임시 파일을 폴더에 남기지 않는다
    await rm(tmp, { force: true }).catch(() => undefined);
    // 오류 안내에는 임시 이름 대신 사용자가 아는 파일 이름이 보이게
    const e = err as NodeJS.ErrnoException & { readOnlyFile?: boolean };
    if (e?.path === tmp) e.path = path;
    // 덮던 파일이 읽기 전용이라 막힌 것(그 권한을 받은 임시 파일을 다시 열지 못한다): 오류 코드는 그대로 두고(지켜보기가 잠김으로 보아
    // 다시 해 본다) 표시만 남겨, 안내가 폴더 권한이 아니라 읽기 전용 파일 문장으로 나가게 한다(errors.ts toUserError)
    if (mode !== undefined && !(mode & 0o222) && (e?.code === 'EACCES' || e?.code === 'EPERM')) e.readOnlyFile = true;
    throw err;
  }
  // 바꿔 넣은 폴더 항목도 디스크에. 못 해도 문서는 이미 제자리라 저장은 성공 (Windows 는 폴더를 열어 sync 할 수 없어 건너뛴다)
  if (process.platform !== 'win32') {
    const dir = await open(dirname(target), 'r').catch(() => null);
    if (dir) await dir.sync().catch(() => undefined).finally(() => dir.close().catch(() => undefined));
  }
}

/** 이름을 먼저 잡아 둔(outputFile claim: 빈 파일) 자리에 결과를 쓴다. 쓰기가 실패하면 잡아 둔 빈 파일을 남기지 않는다 */
export function writeClaimed(path: string, data: Uint8Array | string): Promise<void> {
  return atomicWriteFile(path, data).catch(async (err) => { await rm(path, { force: true }).catch(() => undefined); throw err; });
}

export const READ_ONLY = '읽기 전용 파일이라 덮어쓰지 않았습니다. 다른 이름으로 저장하거나, 파일 속성에서 읽기 전용을 끈 뒤 다시 저장하세요.';

export async function writeFileB64(p: { path: string; data_b64: string; overwrite?: boolean }): Promise<{ path: string }> {
  checkExt(p.path, WRITE_EXT, '저장할');
  if (typeof p.data_b64 !== 'string') throw new Error('저장할 내용이 없습니다.');
  if (p.data_b64.length > (MAX_BYTES / 3) * 4 + 4) throw new Error('파일이 너무 큽니다 (200MB까지).');
  const data = Buffer.from(p.data_b64, 'base64');
  await mkdir(dirname(p.path), { recursive: true });
  // 읽기 전용 파일: 옆에 쓰고 바꿔 넣으면 폴더 권한만 보아 말없이 덮였다(권한은 읽기 전용 그대로)
  if (p.overwrite) {
    await access(p.path, constants.W_OK).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'EACCES' || err.code === 'EPERM') throw new Error(READ_ONLY);
    });
  }
  try {
    await atomicWriteFile(p.path, data, !!p.overwrite);
  } catch (err) {
    if (!p.overwrite && (err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('같은 이름의 파일이 있어 저장하지 않았습니다. 다른 이름을 넣거나, 저장 창에서 그 파일을 골라 덮어쓰세요.');
    }
    throw err;
  }
  return { path: p.path };
}

/** read_file_b64 와 같은 검사(확장자·파일·200MB)를 거친 바이트. base64 를 거치지 않는다 (편집기 열기가 96MB 문서를 두 번 바꿔 엔진 RSS 1.2GB) */
export async function readFileChecked(path: string): Promise<{ data: Buffer; size: number }> {
  checkExt(path, READ_EXT, '읽을');
  const st = await stat(path);
  if (!st.isFile()) throw new Error('파일이 아닙니다. 파일을 고르세요.');
  if (st.size > MAX_BYTES) throw new Error('파일이 너무 큽니다 (200MB까지).');
  return { data: await readFile(path), size: st.size };
}

export async function readFileB64(path: string, preview = false): Promise<{ data_b64: string; name: string; size: number }> {
  const { data, size } = await readFileChecked(path);
  const out = preview && extname(path).toLowerCase() === '.hwpx' ? Buffer.from(await showFieldGuides(data)) : data;
  return { data_b64: out.toString('base64'), name: basename(path), size };
}

/** 편집기에서 내보낸 HWPX 의 미리보기 사본 */
export async function previewBytes(p: { data_b64: string }): Promise<{ data_b64: string }> {
  if (typeof p.data_b64 !== 'string' || !p.data_b64) throw new Error('미리 볼 문서가 없습니다.');
  if (p.data_b64.length > (MAX_BYTES / 3) * 4 + 4) throw new Error('파일이 너무 큽니다 (200MB까지).');
  return { data_b64: Buffer.from(await showFieldGuides(Buffer.from(p.data_b64, 'base64'))).toString('base64') };
}

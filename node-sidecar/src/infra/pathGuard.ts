/** 경로 검증 — UNC 경로 차단, 시스템 디렉토리 차단 */

import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, isAbsolute, win32 } from 'node:path';

const UNC_MESSAGE = '공유 폴더의 네트워크 경로(UNC)는 쓸 수 없습니다. 드라이브 문자(Z:)로 연결한 폴더나 이 PC의 폴더를 고르세요.';

/** UNC 경로 차단 (NTLM 릴레이 등 방지) */
function isUncPath(p: string): boolean {
  return p.startsWith('\\\\') || p.startsWith('//');
}

/** Windows 시스템 디렉토리 차단 */
const BLOCKED_PREFIXES = [
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  'C:\\ProgramData',
].map((p) => p.toLowerCase());

/** 그 폴더 자체이거나 그 안일 때만 — 이름 앞머리만 같은 폴더(C:\Windows.old·C:\ProgramData2)는 시스템 폴더가 아니다 */
export function isBlockedSystemPath(resolved: string): boolean {
  const lower = resolved.toLowerCase();
  return BLOCKED_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(prefix + '\\'));
}

/** 실제 위치 — `..` 를 풀고, 있는 경로는 정션·링크까지 따라간다 (없는 파일은 있는 위 폴더까지 따라간 뒤 나머지를 붙인다) */
export function realOf(p: string): string {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try { return join(realpathSync.native(cur), ...rest); } catch {
      const up = dirname(cur);
      if (up === cur) return resolve(p);
      rest.unshift(basename(cur));
      cur = up;
    }
  }
}

/** p 가 root 폴더(MCP 폴더 제한)이거나 그 안인가. 실제 위치로 견준다: 글자로만 견주면 자모가 갈라진 맥 폴더 이름(NFD)을 완성형(NFC)으로
 *  적거나 제한 폴더가 링크일 때 같은 폴더를 밖으로 보았고, 안에 있는 링크가 가리키는 바깥은 안으로 보았다(65차) */
export function insideReal(p: string, root: string): boolean {
  const norm = (x: string) => realOf(x).normalize('NFC').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const r = norm(root);
  const n = norm(p);
  return n === r || n.startsWith(`${r}/`);
}

/**
 * 경로를 검증하고 정규화된 절대 경로를 반환.
 * 실패 시 Error를 throw.
 */
export function validatePath(rawPath: string): string {
  if (!rawPath || typeof rawPath !== 'string') {
    throw new Error('경로가 비어 있습니다');
  }

  // Windows 확장 길이 경로(\\?\C:\…, 긴 경로를 다루는 프로그램이 넘긴다)는 이 PC 의 경로: 앞머리를 떼고 보통 경로로 본다
  // (시스템 폴더 검사도 그대로). \\?\UNC\… 와 그 밖의 장치 경로(\\.\…·\\?\Volume{…})는 아래에서 네트워크 경로로 막는다
  const extended = /^[\\/]{2}\?[\\/]([A-Za-z]:(?:[\\/].*)?)$/s.exec(rawPath);
  if (extended) rawPath = extended[1];

  // 슬래시를 섞은 "/\\host\\share" 도 윈도 resolve 에선 UNC 로 풀린다 → 윈도 방식 정규화와 resolve 결과로도 본다
  if (isUncPath(rawPath) || isUncPath(win32.normalize(rawPath))) {
    throw new Error(UNC_MESSAGE);
  }

  // 풀기 전에 본다: resolve 는 늘 절대 경로를 내서 뒤에서 보면 상대 경로가 엔진의 현재 폴더(MCP 엔진은 엔진 폴더) 기준으로 그냥 풀렸다
  if (!isAbsolute(rawPath)) {
    throw new Error(`상대 경로(${rawPath})는 어느 폴더 기준인지 알 수 없어 쓸 수 없습니다. 파일·폴더의 절대 경로를 주세요.`);
  }

  const resolved = resolve(rawPath);
  if (isUncPath(resolved)) {
    throw new Error(UNC_MESSAGE);
  }

  if (isBlockedSystemPath(resolved)) {
    throw new Error('시스템 폴더에는 접근할 수 없습니다');
  }

  return resolved;
}

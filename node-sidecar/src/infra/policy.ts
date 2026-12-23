/** 기관 배포 설정 — 정보통신 담당자가 파일 하나로 여러 PC에 같은 설정을 미리 넣고 일부는 고정한다
 *
 * 찾는 곳(처음으로 쓸 수 있는 하나만): 기계 전체(Windows %ProgramData%\KorDoc AI\policy.json,
 * macOS /Library/Application Support/KorDoc AI/policy.json) → 설치 폴더(동봉 Node <resources>/node/node 의 위 폴더 policy.json) → 환경변수 KORDOC_AI_POLICY (policyCandidates).
 * 형식 v1: { "version": 1, "notice": "…", "defaults": { 설정 일부 }, "locked": { 설정 일부 } }
 * 값은 기본 설정과 같은 자리·같은 타입만 받고 나머지는 그 값만 버린다(로그).
 * 파일 자체가 깨졌으면(못 읽음·UTF-8 아님·JSON 아님·version 다름) 통째로 무시하고 error 로 화면에 알린다.
 */

import { execFile, execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { logger } from './logger.js';
import { isBlockedSystemPath } from './pathGuard.js';
import { parsePolicyJson, type PolicyJson } from './policy-json.js';
import { winTool } from './win-tools.js';

/** 네트워크 경로(UNC) 꼴. Windows 확장 길이 경로 \\?\C:\… 는 이 PC 의 경로라 빼고(pathGuard 와 같다, 64차), \\?\UNC\… 는 네트워크 */
const isUncLike = (v: string) => !/^[\\/]{2}\?[\\/][A-Za-z]:(?:[\\/]|$)/.test(v) && (v.startsWith('\\\\') || v.startsWith('//') || win32.normalize(v).startsWith('\\\\'));

type Obj = Record<string, unknown>;

/** 절대 경로인가 (pathGuard 와 같이: \\?\C:\… 는 이 PC 의 경로) */
const isAbsPath = (v: string) => (process.platform === 'win32' ? win32.isAbsolute(v.replace(/^[\\/]{2}\?[\\/](?=[A-Za-z]:)/, '')) : posix.isAbsolute(v));
const NOT_ABSOLUTE = '절대 경로가 아니어서 쓸 수 없음(%USERPROFILE%·~ 는 풀어 쓰지 않음)';

/** 저장 위치로 쓰면 모든 저장이 막히는 값인가 (validatePath 가 거절하는 것). 빈 글자는 "원본 옆"이라 괜찮다.
 *  %USERPROFILE% 로 적은 저장 위치는 알림 없이 받아 문서 만들기·변환이 모두 "상대 경로…" 로 실패했고, 고정된 칸이라 고칠 수도 없었다(65차) */
function dirProblem(raw: string): string | undefined {
  const v = raw.trim();
  if (!v) return undefined;
  if (isUncLike(v)) return '네트워크 경로(UNC)는 쓸 수 없음: 드라이브 문자(Z:)로 연결한 폴더를 쓰세요';
  if (!isAbsPath(v)) return `${NOT_ABSOLUTE}: 드라이브부터 적으세요. 사용자마다 다른 폴더가 필요하면 이 항목을 빼면 각자 문서 폴더의 "KorDoc AI 결과"에 저장합니다`;
  if (process.platform === 'win32' && isBlockedSystemPath(win32.normalize(v.replace(/^[\\/]{2}\?[\\/]/, '')))) return '시스템 폴더에는 저장할 수 없음: 다른 폴더를 적으세요';
  return undefined;
}

export interface Policy {
  source: string;
  notice?: string;
  /** 검사를 통과한 값만 */
  defaults: Obj;
  locked: Obj;
  /** 고정된 항목 경로 ("privacy.offline" 꼴) */
  lockedPaths: string[];
  /** 파일을 쓰지 못한 까닭 — 있으면 defaults·locked 는 비어 있다 */
  error?: string;
  /** 소유자·권한을 확인하지 못해 미뤄 둔 것 (나쁘다고 확인된 것이 아니다) → 잠시 뒤 다시 본다 */
  unverified?: boolean;
  /** 파일은 읽었지만 쓰지 않은 값들 ("locked.ai.provider: 모르는 값 …") */
  problems?: string[];
  /** 고정한 값이 틀려 가장 조이는 값으로 대신 고정한 칸 ("ai.provider" 꼴, FAILSAFE) */
  failsafe?: string[];
}

/** 합칠 때 절대 쓰지 않는 키 (프로토타입 오염) */
export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** 윈도의 기계 전체 자료 폴더. MCP 서버로 뜬 엔진은 AI 프로그램이 넘기는 좁은 환경만 받아 ProgramData 변수가 없을 수 있다.
 *  그때 이 자리를 후보에서 빼면 기관이 고정한 폐쇄망 모드·AI 서버 주소가 MCP 쪽에서만 풀린다 → 다른 변수와 기본 자리로 찾는다 */
const programData = (env: NodeJS.ProcessEnv): string => env.ProgramData || env.PROGRAMDATA || env.ALLUSERSPROFILE || `${env.SystemDrive || 'C:'}\\ProgramData`;
/** 윈도 기본 설치의 기계 자료 폴더 자리. 환경 변수는 일반 사용자가 자기 계정에서 바꿀 수 있어(setx ProgramData …), 그것만 보면
 *  정책 자리가 사용자 폴더로 바뀌어 기관 정책 파일을 읽지도 않았다(폐쇄망·AI 서버 고정이 풀림) → 이 자리를 늘 먼저 본다 */
const FIXED_POLICY = 'C:\\ProgramData\\KorDoc AI\\policy.json';
/** 윈도 기계 전체 정책 자리들: 고정 자리, 그리고 환경 변수가 가리키는 자리(다르면). 둘 다 관리자 소유일 때만 믿는다(isMachineSpot) */
const machineSpots = (env: NodeJS.ProcessEnv): string[] => {
  const fromVar = win32.join(programData(env), 'KorDoc AI', 'policy.json');
  return fromVar.toLowerCase() === FIXED_POLICY.toLowerCase() ? [FIXED_POLICY] : [FIXED_POLICY, fromVar];
};

/** 찾을 자리, 앞에서부터: 기계 전체 → 설치 폴더 → 환경 변수. 환경 변수가 앞이면 일반 사용자가 자기 계정 변수 하나로 기관 파일 대신 빈 정책을 읽혀
 *  폐쇄망 모드·AI 서버 주소 고정이 모두 풀렸다(관리자 권한 불필요). 설치 폴더도 환경 변수보다 앞: MSI 로 Program Files 에 깐 설치 폴더는
 *  관리자만 고치는데, 환경 변수가 앞이면 그 정책을 읽지도 않았다. 환경 변수 자리는 앞의 둘이 없거나 믿지 못할 때만 쓰이고,
 *  그때도 믿지 못한 앞 정책의 조이는 고정값은 남는다(withSkipped) */
export function policyCandidates(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, execPath = process.execPath): string[] {
  const path = platform === 'win32' ? win32 : posix;
  const out: string[] = [];
  if (platform === 'win32') out.push(...machineSpots(env));
  if (platform === 'darwin') out.push('/Library/Application Support/KorDoc AI/policy.json');
  // 설치본은 동봉 Node(<resources>/node/node[.exe])로 돈다 → <resources>/policy.json (Windows 는 설치 폴더)
  const nodeDir = path.dirname(execPath);
  if (path.basename(nodeDir) === 'node' && /^node(\.exe)?$/i.test(path.basename(execPath))) out.push(path.join(path.dirname(nodeDir), 'policy.json'));
  const fromEnv = env.KORDOC_AI_POLICY?.trim();
  if (fromEnv) out.push(fromEnv);
  return out;
}

/** 파일의 판 표지: 없으면 '-', 있으면 수정 시각·크기, 있는지도 볼 수 없으면(폴더에 들어갈 권한이 없음 등) 'denied:코드'.
 *  정책 폴더를 관리자만 열게 둔 PC 에서 statSync 가 EACCES 를 던져 설정 읽기·변환·저장이 모두 실패했고(65차), existsSync 는
 *  그 파일을 "없음"이라 해서 고정이 말없이 풀린다 → "없음"과 "볼 수 없음"을 가른다 */
export function fileMark(path: string): string {
  try {
    const st = statSync(path, { throwIfNoEntry: false });
    return st ? `${st.mtimeMs}:${st.size}` : '-';
  } catch (err) {
    return `denied:${(err as NodeJS.ErrnoException).code ?? ''}`;
  }
}

/** 관리자 쪽 계정 — Administrators(BA)·SYSTEM(SY)·TrustedInstaller·기본 관리자 계정(LA)·도메인·엔터프라이즈 관리자(DA·EA) */
const isAdminSid = (sid: string) => ['BA', 'SY', 'LA', 'DA', 'EA', 'S-1-5-32-544', 'S-1-5-18'].includes(sid)
  || sid.startsWith('S-1-5-80-956008885-') || /^S-1-5-21-[\d-]+-(?:500|512|519)$/.test(sid);

/** 보안 설명자(SDDL)의 소유자가 관리자 쪽인가 */
export function adminOwned(sddl: string): boolean {
  return isAdminSid(/^\s*O:(S-[\d-]+|[A-Z]{2})/.exec(sddl)?.[1] ?? '');
}

/** SDDL 권한 이름 → 비트 */
const RIGHT_BITS: Record<string, number> = {
  CC: 0x1, DC: 0x2, LC: 0x4, SW: 0x8, RP: 0x10, WP: 0x20, DT: 0x40, LO: 0x80, CR: 0x100,
  SD: 0x10000, RC: 0x20000, WD: 0x40000, WO: 0x80000,
  GA: 0x10000000, GX: 0x20000000, GW: 0x40000000, GR: 0x80000000,
  FA: 0x1f01ff, FR: 0x120089, FW: 0x120116, FX: 0x1200a0,
};
/** 파일: 내용 쓰기·덧붙이기·지우기·권한 바꾸기·소유자 바꾸기·모든 권한 */
const FILE_WRITE = 0x2 | 0x4 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000;
/** 폴더: 안의 파일 지우기·폴더 지우기(이름 바꾸기)·권한 바꾸기·소유자 바꾸기·모든 권한. 새 파일 만들기는 뺀다(%ProgramData% 기본값이고, 만든 파일은 소유자 검사에 걸린다) */
const DIR_WRITE = 0x40 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000;

/** 관리자 쪽이 아닌 계정이 고칠 수 있는가 — 허용 항목(ACE) 가운데 쓰기·지우기·권한 바꾸기가 든 것이 있으면 true.
 *  소유자만 보면 모자라다: 일반 사용자가 폴더를 먼저 만들어 물려줄 권한을 넣어 두면, 관리자가 넣은 파일이 "관리자 소유"이면서 그 사용자가 고칠 수 있다.
 *  읽지 못하는 권한 표기는 위험한 것으로 본다 */
export function writableByOthers(sddl: string, folder = false): boolean {
  const from = sddl.indexOf('D:');
  if (from < 0) return true; // 권한 목록이 없으면(읽지 못했으면) 믿지 않는다
  // 감사 목록(S:)의 시작은 괄호 밖에서만 찾는다. 조건식 글자 안의 "S:" 에서 자르면 그 뒤의 허용 항목을 못 본다
  let sacl = -1;
  for (let i = from + 2, depth = 0; i < sddl.length - 1; i++) {
    if (sddl[i] === '(') depth++;
    else if (sddl[i] === ')') depth = Math.max(0, depth - 1);
    else if (!depth && sddl[i] === 'S' && sddl[i + 1] === ':') { sacl = i; break; }
  }
  const dacl = sddl.slice(from, sacl < 0 ? undefined : sacl);
  // 권한 목록이 아예 없는 꼴(널 DACL)은 누구나 모든 권한이다
  if (/NO_ACCESS_CONTROL/i.test(dacl)) return true;
  const danger = folder ? DIR_WRITE : FILE_WRITE;
  for (const m of dacl.matchAll(/\(([^)]*)\)/g)) {
    const [type = '', flags = '', rights = '', , , sid = ''] = m[1].split(';').map((x, i) => (i === 2 && /^0x/i.test(x) ? x : x.toUpperCase()));
    if (type !== 'A' && type !== 'XA') continue;
    // 파일에서는 "물려주기 전용" 항목이 그 파일에 적용되지 않는다. 폴더에서는 물려줄 권한도 본다
    if (!folder && flags.includes('IO')) continue;
    // 소유자 권한(OW)은 소유자 검사가 따로 막는다.
    // 만든 사람(CO)에게 주는 권한은 그 사람이 만든 것에만 붙는다(%ProgramData% 기본값) → 남이 만든 파일은 소유자 검사에 걸린다
    if (isAdminSid(sid) || sid === 'OW' || sid === 'CO') continue;
    let mask = 0;
    if (/^0x[0-9a-f]+$/i.test(rights)) mask = parseInt(rights, 16);
    else for (const code of rights.match(/../g) ?? []) mask |= RIGHT_BITS[code] ?? danger;
    if (rights.length % 2 && !/^0x/i.test(rights)) mask |= danger;
    if (mask & danger) return true;
  }
  return false;
}

// Windows PowerShell 5가 호출 앱의 모듈 경로를 물려받으면 Get-Acl을 못 읽는 PC가 있다.
const SDDL_ARGS = ['-NoProfile', '-NonInteractive', '-Command', [
  "$ErrorActionPreference = 'Stop'",
  '$p = $env:KORDOC_POLICY_FILE',
  '$acl = if ([IO.Directory]::Exists($p)) { [IO.Directory]::GetAccessControl($p) } else { [IO.File]::GetAccessControl($p) }',
  "$acl.GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]'Owner, Access')",
].join('; ')];

/** 파일·폴더의 SDDL 을 읽는다 (Windows). 경로는 환경 변수로 넘겨 따옴표·특수 문자 문제를 피한다.
 *  엔진이 설정을 처음 정할 때만 쓴다(그 전에 요청을 받으면 안 된다). 그 뒤의 다시 보기는 readOwnerSddlAsync */
function readOwnerSddl(path: string): string {
  return execFileSync(winTool('powershell'), SDDL_ARGS, {
    env: { ...process.env, KORDOC_POLICY_FILE: path }, encoding: 'utf-8', timeout: 15_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  });
}

/** readOwnerSddl 의 비동기판: PowerShell 이 15초를 다 써도 엔진(AI 글 흘리기·편집기 서버·다른 호출)은 멈추지 않는다 */
function readOwnerSddlAsync(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(winTool('powershell'), SDDL_ARGS, {
      env: { ...process.env, KORDOC_POLICY_FILE: path }, encoding: 'utf-8', timeout: 15_000, windowsHide: true,
    }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    child.stdin?.end();
  });
}

type OwnerState = 'ok' | 'bad' | 'unknown';
/** 판정 기억 — 소유자·권한은 파일 수정 시각을 바꾸지 않으므로 잠깐만 기억한다(오래 떠 있는 MCP 서버가 고친 권한을 다시 본다) */
const ownerSeen = new Map<string, { state: OwnerState; at: number }>();
const SEEN_MS = 60_000;
const ownerKey = (path: string, st: { mtimeMs: number; size: number }) => `${path}|${st.mtimeMs}|${st.size}`;
const judge = (file: string, dir: string): OwnerState => (adminOwned(file) && !writableByOthers(file) && adminOwned(dir) && !writableByOthers(dir, true) ? 'ok' : 'bad');

/** 뒤에서 다시 본 판정이 바뀌었을 때 부를 것 (config 가 설정을 다시 짠다) */
let changedHook: (() => void) | null = null;
export function onMachinePolicyChange(fn: (() => void) | null): void { changedHook = fn; }
const checking = new Map<string, Promise<void>>();

/** 소유자·권한을 비동기로 다시 보고 기억을 바꾼다. 판정이 바뀌면 onMachinePolicyChange 로 알린다 */
function recheck(path: string, read: (p: string) => Promise<string>): Promise<void> {
  const running = checking.get(path);
  if (running) return running;
  const p = (async () => {
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st) return;
    const key = ownerKey(path, st);
    const prev = ownerSeen.get(key)?.state ?? 'unknown';
    let state: OwnerState;
    try {
      const [file, dir] = await Promise.all([read(path), read(win32.dirname(path))]);
      state = judge(file, dir);
    } catch {
      state = 'unknown';
    }
    ownerSeen.set(key, { state, at: Date.now() });
    if (state !== prev) changedHook?.();
  })().finally(() => checking.delete(path));
  checking.set(path, p);
  return p;
}

/** 기계 전체 자리의 정책 파일을 엔진을 멈추지 않고 다시 본다 (미뤄 둔 정책 다시 보기). Windows 만 */
export async function recheckMachinePolicies(read: (p: string) => Promise<string> = readOwnerSddlAsync, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== 'win32') return;
  await Promise.all(policyCandidates().filter((p) => isMachineSpot(p) && existsSync(p)).map((p) => recheck(p, read)));
}

/** 기계 전체 자리(%ProgramData%·/Library)의 정책 파일을 믿어도 되는가 — 파일과 그 폴더의 소유자가 관리자·시스템이고,
 *  관리자 쪽이 아닌 계정이 고칠 수 없을 때만.
 *  %ProgramData% 는 일반 사용자도 폴더와 파일을 만들 수 있다. 이것을 보지 않으면 여럿이 쓰는 PC 에서 한 사용자가 정책 파일을 심거나 고쳐
 *  다른 사용자의 앱이 엉뚱한 실행 파일을 띄우거나(구독 프로그램 위치) 문서를 엉뚱한 서버로 보내게(AI 서버 주소) 할 수 있다.
 *  확인하지 못하면(확인 도구가 막힘) 믿지 않는다 */
export function machinePolicyTrusted(path: string, platform: NodeJS.Platform = process.platform, readSddl: (p: string) => string = readOwnerSddl, now = Date.now()): boolean {
  return machinePolicyState(path, platform, readSddl, now) === 'ok';
}

/** ok: 믿는다 · bad: 소유자·권한이 나쁘다 · unknown: 확인하지 못했다(확인 도구가 막히거나 응답이 늦음. 믿지 않되, 나중에 다시 본다).
 *  background 를 주면 PowerShell 을 기다리지 않는다(엔진이 요청을 받는 중). 기억한 판정을 쓰고(없으면 unknown: 조이는 값만 적용),
 *  기억이 없거나 오래됐으면 background 로 뒤에서 다시 본다 */
export function machinePolicyState(path: string, platform: NodeJS.Platform = process.platform, readSddl: (p: string) => string = readOwnerSddl, now = Date.now(), background?: (p: string) => Promise<string>): OwnerState {
  const cachedOnly = background !== undefined;
  try {
    const st = statSync(path);
    if (platform !== 'win32') return st.uid === 0 && (st.mode & 0o022) === 0 ? 'ok' : 'bad';
    const key = ownerKey(path, st);
    const hit = ownerSeen.get(key);
    // 확인 못 한 판정은 동기 확인 때는 쓰지 않는다(다시 확인해 본다)
    if (hit && now - hit.at < SEEN_MS && (cachedOnly || hit.state !== 'unknown')) return hit.state;
    if (background) {
      void recheck(path, background);
      return hit?.state ?? 'unknown';
    }
    const state = judge(readSddl(path), readSddl(win32.dirname(path)));
    ownerSeen.set(key, { state, at: now });
    return state;
  } catch {
    return 'unknown';
  }
}

/** 이 자리는 기계 전체 정책 자리인가 (환경 변수로 준 자리·설치 폴더는 아니다: 그 사용자 자신만 바꿀 수 있다) */
function isMachineSpot(source: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  if (env.KORDOC_AI_POLICY?.trim() === source) return false;
  if (platform === 'win32') return machineSpots(env).some((m) => win32.normalize(source).toLowerCase() === m.toLowerCase());
  return platform === 'darwin' && source === '/Library/Application Support/KorDoc AI/policy.json';
}

/** 이 엔진이 잘 읽어 쓰던 정책 (자리 → 정책). 도는 중에 파일을 열 수 없게 되면(담당자가 폴더 권한을 좁힘, 백신이 쥠) 이것을 그대로 쓴다:
 *  MCP 엔진은 도구를 부를 때마다 정책을 다시 보는데, 못 읽은 정책을 버렸더니 고정한 가리기·폐쇄망 모드가 풀려 전화번호가 원문으로 나갔다 */
const lastGood = new Map<string, Policy>();

/** 파일을 열 수 없을 때 화면에 보일 문장. unopened: 파일이 있는데 열지 못했다(그새 지운 것이 아니다) */
function openError(err: unknown): Error & { unopened: boolean } {
  const code = (err as NodeJS.ErrnoException).code ?? String(err);
  return Object.assign(new Error(/^(?:EACCES|EPERM)$/.test(code)
    ? `이 계정에 읽기 권한이 없어 파일을 열 수 없습니다(${code}). 정책 파일과 그 폴더의 권한에서 쓰기는 관리자만, 읽기는 사용자에게도 허용하세요`
    : `파일을 열 수 없습니다(${code}). 파일 위치와 읽기 권한을 확인하세요`), { unopened: code !== 'ENOENT' });
}

/** 파일 → JSON 객체. 실패하면 화면에 그대로 보일 문장(무엇이 틀렸는지 + 할 일)으로 던진다 */
function readPolicyFile(source: string): PolicyJson & { value: Obj } {
  let buf: Buffer;
  try {
    buf = readFileSync(source);
  } catch (err) {
    throw openError(err);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf); // 메모장이 붙이는 BOM 은 여기서 떨어진다
  } catch {
    throw new Error('UTF-8로 저장된 파일이 아닙니다. 메모장의 다른 이름으로 저장에서 인코딩을 UTF-8로 고르세요');
  }
  try {
    JSON.parse(text);
  } catch (err) {
    // V8 오류 문장에는 파일 원문 조각(키가 있을 수 있음)이 섞이므로 줄·칸만 옮긴다
    const at = /line (\d+) column (\d+)/.exec((err as Error).message);
    throw new Error(`${at ? `${at[1]}번째 줄 ${at[2]}번째 칸 근처의 ` : ''}JSON 문법이 틀렸습니다. 쉼표·따옴표·괄호를 확인하세요`);
  }
  const read = parsePolicyJson(text);
  const raw = read.value;
  if (!isObj(raw)) throw new Error('{ }로 감싼 JSON이 아닙니다. 맨 앞은 {, 맨 끝은 }여야 합니다');
  if (raw.version !== 1) throw new Error('"version": 1이 없습니다. 맨 위에 "version": 1을 넣으세요');
  return { ...read, value: raw };
}

const KIND: Record<string, string> = { string: '글자', number: '숫자', boolean: 'true·false' };

/** 설정 한 칸 글의 상한(경로·주소·이름 모두 이 안이다). 기관 배포 설정(pick)과 설정 저장(config)이 같이 쓴다:
 *  정책 읽기만 길이를 보지 않아, 정책의 4,097자 글이 그대로 실리면 화면이 그 구획을 통째로 저장할 때 상한에 걸려 사용자가 그 구획의
 *  어느 칸도 저장하지 못했다(97차 k42: 글 칸 30개 모두. 목록 칸은 97차 k37 이 같은 까닭으로 맞췄다) */
export const MAX_TEXT = 4_096;
/** 목록 항목 글의 상한(직위·쉬는 날 한 줄·머리 칸 이름)과 목록 칸의 항목 수 상한 */
export const MAX_ITEM_TEXT = 200;
export const MAX_ITEMS = 100;
export const itemText = (x: unknown): boolean => typeof x === 'string' && x.length <= MAX_ITEM_TEXT;
/** 목록 칸의 항목 꼴 (설정 경로 → 검사). 결재선은 직위 글자, 지출조서 칸 대응은 머리 칸·넣을 값 글자.
 *  기관 배포 설정(pick)과 settings.json(config dropBadShapes)이 같이 쓴다 */
export const ITEM_OK: Record<string, (x: unknown) => boolean> = {
  'org.approval_line': itemText,
  // 더 쉬는 날("2026-12-24 기관 휴무" 줄): 빠져 있어 글자 아닌 항목·1MB 한 줄도 그대로 들어갔다(64차)
  'org.holidays': itemText,
  'receipt.columns': (x) => isObj(x) && itemText(x.header) && itemText(x.field),
};

/** 정해진 값만 받는 자리 (대소문자·앞뒤 빈칸은 맞춰 받는다) */
const ENUMS: Record<string, readonly string[]> = {
  'ai.provider': ['none', 'embedded', 'openai', 'local', 'gemini', 'anthropic', 'claude-code', 'codex', 'gemini-cli'],
  'ai.embedded.gpu': ['auto', 'off'],
  'convert.ocr': ['auto', 'force', 'off'],
  'general.log_level': ['debug', 'info', 'warn', 'error'],
};
/** 정수 범위 [최소, 최대, 안내]. impact.baselines.* 는 일 종류마다 한 건 기준 분 */
const RANGES: Record<string, readonly [number, number, string]> = {
  // 아래 끝은 0·음수만 막을 만큼 낮게 둔다(시험은 0.3초 상한으로 멈춘 서버를 흉내 낸다)
  'ai.timeout_ms': [100, 3_600_000, '0.1초~60분(100~3600000 밀리초)의 정수'],
  // 음수·소수·1e300 기준 시간이 효과 화면에 "-2시간 -30분"·끝없는 수로 나왔다
  'impact.baselines.*': [0, 1_440, '0~1440분(하루)의 정수'],
};

/** 꼴(타입)은 맞는 값의 뜻 검사: 설정 자리(path: "ai.timeout_ms")마다. 맞으면 쓸 값(대소문자를 맞춘 값), 아니면 까닭.
 *  AI 시간 상한 0·음수·1e10 이면 모든 AI 가 1ms 안에 실패했고, 공급자 "Embedded" 같은 대소문자 틀림에 AI 가 모두 막혔다.
 *  기관 배포 설정(pick)과 settings.json(config dropBadShapes)이 같이 쓴다 */
export function checkValue(path: string, v: unknown): { value: unknown } | { why: string } {
  const key = path.startsWith('impact.baselines.') ? 'impact.baselines.*' : path;
  const list = ENUMS[key];
  if (list && typeof v === 'string') {
    const hit = list.find((x) => x === v.trim().toLowerCase());
    return hit ? { value: hit } : { why: `모르는 값 "${v.slice(0, 40)}"(${list.join('·')} 가운데 하나여야 함)` };
  }
  const range = RANGES[key];
  if (range && typeof v === 'number') {
    const [lo, hi, text] = range;
    return Number.isInteger(v) && v >= lo && v <= hi ? { value: v } : { why: `${text}여야 함` };
  }
  return { value: v };
}

/** 고정(locked)한 값이 틀렸을 때 버리지 않고 대신 고정하는 가장 조이는 값과 그 이름. 버리면 그 칸이 풀려, 기관이 외부 AI·구독 프로그램을
 *  막거나 폐쇄망 모드를 고정하려다 철자 하나 틀린 정책(provider "embeded", offline "true")에서 사용자가 외부 AI 를 고를 수 있었다 */
export const FAILSAFE: Readonly<Record<string, readonly [unknown, string]>> = {
  'ai.provider': ['none', 'AI 끔'],
  'privacy.offline': [true, '폐쇄망 모드 켬'],
  'ai.allow_subscription': [false, '구독 계정 연결 막음'],
  'ai.redact_before_cloud': [true, '보내기 전 가리기 켬'],
};

/** 고정(locked)의 구획이 { } 묶음이 아닐 때 대신 고정하는 칸: 묶음째 버리면 그 구획의 보안 칸이 모두 풀렸다 */
const SECTION_FAILSAFE: Readonly<Record<string, string>> = { ai: 'ai.provider', privacy: 'privacy.offline' };

/** 두 글의 편집 거리(대소문자 무시, 넣기·빼기·바꾸기·이웃 두 글자 맞바꾸기를 한 번으로) */
export function editDistance(a: string, b: string): number {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  const d: number[][] = Array.from({ length: s.length + 1 }, (_, i) => [i, ...Array<number>(t.length).fill(0)]);
  for (let j = 1; j <= t.length; j++) d[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[s.length][t.length];
}

/** 고정(locked) 아래 모르는 키가 철자를 틀린 보안 칸인가: 설정 자리("ai.provder")가 FAILSAFE 칸과 편집 거리 2 이내이거나,
 *  구획 없이 바로 적은 키("offline")가 그 칸 이름과 2 이내. 값이 묶음이면 안의 키마다 본다("privcy": { "offline": … }) */
function typoSlots(set: string, v: unknown): string[] {
  if (isObj(v)) return [...new Set(Object.entries(v).flatMap(([k, x]) => typoSlots(`${set}.${k}`, x)))];
  return Object.keys(FAILSAFE).filter((slot) => editDistance(set, slot) <= 2 || (!set.includes('.') && editDistance(set, slot.slice(slot.indexOf('.') + 1)) <= 2));
}

/** 고정한 칸들에 가장 조이는 값을 넣는다 (철자 틀린 키가 바른 키보다 뒤에 와도, 바른 키가 함께 있어도 조이는 값이 이기게) */
function applyFailsafe(locked: Obj, slots: readonly string[]): void {
  for (const slot of slots) {
    const [section, key] = slot.split('.');
    const sec = isObj(locked[section]) ? (locked[section] as Obj) : (locked[section] = {});
    sec[key] = FAILSAFE[slot][0];
  }
}

/** shape(기본 설정)와 같은 자리·같은 타입인 값만 남긴다. 정해진 값·범위도 본다(checkValue).
 *  고정(locked) 쪽의 FAILSAFE 칸은 틀린 값 대신 가장 조이는 값으로 두고 그 칸을 pinned 에 적는다.
 *  고정 쪽의 철자 틀린 키(typoSlots)·묶음이 아닌 구획(SECTION_FAILSAFE)은 pinned 에만 적고, 값은 다 고른 뒤 applyFailsafe 가 넣는다 */
function pick(raw: Obj, shape: Obj, at: string, drop: (path: string, why: string) => void, pinned: string[], note: (path: string, why: string) => void): Obj {
  const out: Obj = {};
  const free = Object.keys(shape).length === 0; // 자유 키 맵 — 지금은 impact.baselines(일 종류 → 분)뿐
  /** "locked.ai.timeout_ms" → "ai.timeout_ms" */
  const setting = (path: string) => path.slice(path.indexOf('.') + 1);
  const bad = (k: string, path: string, why: string) => {
    const safe = path.startsWith('locked.') ? FAILSAFE[setting(path)] : undefined;
    if (!safe) { drop(path, why); return; }
    out[k] = safe[0];
    pinned.push(setting(path));
    drop(path, `${why}. 대신 가장 조이는 값(${safe[1]})으로 고정함`);
  };
  const put = (k: string, path: string, v: unknown) => {
    const c = checkValue(setting(path), v);
    if ('why' in c) bad(k, path, c.why); else out[k] = c.value;
  };
  for (const [k, v] of Object.entries(raw)) {
    const path = `${at}.${k}`;
    if (FORBIDDEN_KEYS.has(k)) drop(path, '쓸 수 없는 이름');
    else if (free) {
      if (typeof v === 'number') put(k, path, v);
      else drop(path, '숫자가 아님');
    } else if (!Object.hasOwn(shape, k)) {
      const slots = path.startsWith('locked.') ? typoSlots(setting(path), v) : [];
      if (!slots.length) { drop(path, '없는 항목(철자를 확인하세요)'); continue; }
      pinned.push(...slots);
      drop(path, `없는 항목. ${slots.map((s) => `"${s}"`).join('·')} 칸과 철자가 가까워 그 칸으로 보고 가장 조이는 값(${slots.map((s) => FAILSAFE[s][1]).join('·')})으로 고정함`);
    } else if (isObj(shape[k])) {
      if (!isObj(v)) {
        const slot = path.startsWith('locked.') ? SECTION_FAILSAFE[setting(path)] : undefined;
        if (slot) pinned.push(slot);
        drop(path, slot ? `{ } 묶음이 아님. 대신 가장 조이는 값(${FAILSAFE[slot][1]})으로 고정함` : '{ } 묶음이 아님');
        continue;
      }
      const sub = pick(v, shape[k] as Obj, path, drop, pinned, note);
      if (Object.keys(sub).length) out[k] = sub;
    } else if (Array.isArray(shape[k])) {
      // 목록 칸(결재선·더 쉬는 날·지출조서 칸 대응)은 설정 저장과 같은 상한·항목 꼴로 받는다: 문서가 100개까지라 적은 더 쉬는 날 101개를
      // 그대로 받아, 화면이 내 기관 정보를 통째로 저장할 때 상한에 걸려 사용자가 한 칸도 저장하지 못했다
      const ok = ITEM_OK[setting(path)];
      const what = ok === itemText ? '글자 목록' : `{ "header": 글자, "field": 글자 } 목록(글자는 ${MAX_ITEM_TEXT}자까지)`;
      if (!Array.isArray(v) || !ok) drop(path, `${what}이 아님`);
      else if (v.length > MAX_ITEMS) drop(path, `${MAX_ITEMS}개까지 넣을 수 있음(지금 ${v.length.toLocaleString('en-US')}개)`);
      else if (v.every(ok)) out[k] = structuredClone(v);
      else drop(path, ok === itemText && v.every((x) => typeof x === 'string') ? `항목 글은 ${MAX_ITEM_TEXT}자까지 넣을 수 있음` : `${what}이 아님`);
    } else if (typeof v === 'string' && typeof shape[k] === 'string' && v.length > MAX_TEXT) {
      bad(k, path, `글은 ${MAX_TEXT.toLocaleString('en-US')}자까지 넣을 수 있음(지금 ${v.length.toLocaleString('en-US')}자)`);
    } else if (typeof v === 'string' && /dir$/.test(k) && dirProblem(v)) {
      // 모든 저장을 막는 저장 위치(공유 폴더 UNC 등)는 그 값만 빼고 기본 위치(문서\KorDoc AI 결과)로
      drop(path, dirProblem(v)!);
    } else if (typeof v === typeof shape[k]) {
      put(k, path, v);
      // 다른 경로 칸은 값을 빼지 않고 알리기만: 구독 프로그램 위치를 빼면 고정한 자리 대신 PATH 에서 찾은 것을 띄운다
      if (typeof v === 'string' && v && /(?:_path|^seal_image)$/.test(k) && !isAbsPath(v) && !isUncLike(v)) note(path, `${NOT_ABSOLUTE}. 이 값으로는 그 기능이 동작하지 않으니 드라이브부터 적으세요`);
    }
    else bad(k, path, `${KIND[typeof shape[k]]}여야 함`);
  }
  return out;
}

/** 값이 든 맨 끝 경로들 (배열·자유 키 맵의 값은 끝으로 본다) */
function leafPaths(o: Obj, prefix = ''): string[] {
  return Object.entries(o).flatMap(([k, v]) => (isObj(v) ? leafPaths(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
}

/** 정책 파일을 찾아 읽는다. 없으면 null. shape 는 정할 수 있는 구획의 기본값.
 *  앞 자리의 파일을 못 쓰면(믿지 못하는 소유자·권한, 깨진 파일) 다음 자리로 넘어간다: 일반 사용자가 %ProgramData% 에 아무 파일이나
 *  만들어 두는 것만으로 설치 폴더의 기관 정책(폐쇄망 모드·AI 서버 주소 고정)이 통째로 풀리면 안 된다 */
export function loadPolicy(shape: Obj, opts: { cachedOnly?: boolean } = {}): Policy | null {
  let failed: Policy | null = null;
  /** 앞 자리에서 쓰지 못하고 넘긴 정책들 (조이는 고정값·다시 확인 표지·못 쓴 까닭을 뒤 정책에도 얹는다) */
  const skipped: Policy[] = [];
  for (const source of policyCandidates()) {
    if (fileMark(source) === '-') { lastGood.delete(source); continue; }
    const one = readPolicy(source, shape, opts.cachedOnly ?? false);
    if (!one.error) return withSkipped(one, skipped);
    failed ??= one;
    skipped.push(one);
  }
  // 쓸 수 있는 정책이 하나도 없어도 뒤 자리에서 고른 조이는 고정값은 남긴다
  return failed && withSkipped(failed, skipped.slice(1));
}

/** 뒤 자리(설치 폴더·사용자가 고칠 수 있는 곳)의 정책이 이겨도, 앞의 기계 정책에서 고른 조이는 고정값(폐쇄망 모드 등)과 다시 확인 표지는 남긴다.
 *  안 그러면 설치 폴더에 {"version":1} 한 줄만 두어도 ProgramData 정책이 확인되기 전까지 기관이 고정한 폐쇄망 모드가 풀렸다.
 *  앞 정책을 못 쓴 까닭은 problems 로 싣는다: 열 수 없는 파일은 무엇을 고정했는지도 몰라 조일 수 없는데, 화면에는 뒤 정책이 적용됐다고만 나왔다(65차) */
export function withSkipped(p: Policy, skipped: Policy[]): Policy {
  if (!skipped.length) return p;
  const locked: Obj = { ...p.locked };
  const paths = new Set(p.lockedPaths);
  for (const s of skipped) {
    for (const [section, values] of Object.entries(s.locked)) {
      locked[section] = { ...(isObj(locked[section]) ? (locked[section] as Obj) : {}), ...(isObj(values) ? values : {}) };
    }
    s.lockedPaths.forEach((x) => paths.add(x));
  }
  const failsafe = [...new Set([...(p.failsafe ?? []), ...skipped.flatMap((s) => s.failsafe ?? [])])];
  const problems = [...skipped.flatMap((s) => (s.error ? [`${s.source}: ${s.error}`] : [])), ...(p.problems ?? [])];
  return { ...p, locked, lockedPaths: [...paths], ...(problems.length ? { problems } : {}), ...(failsafe.length ? { failsafe } : {}), ...(skipped.some((s) => s.unverified) ? { unverified: true } : {}) };
}

/** 믿지 못하는 정책 파일에서 조이는 쪽 고정값만 고른다: 믿는 정책과 똑같이 고르고(틀린 값·철자도 조이는 값으로) FAILSAFE 칸이면서 값이
 *  가장 조이는 값인 것만 남긴다. 예전에는 세 칸을 글자 그대로 견줘, 확인 도구가 막힌 PC 에서 AI 끔(provider none)·offline "true"·
 *  "Locked" 고정이 모두 풀린 채 외부 AI 로 나갔다(65차). 못 읽으면 빈 것 */
function tightenOnly(source: string, shape: Obj): { locked: Obj; failsafe: string[] } {
  let read: ReturnType<typeof readPolicyFile>;
  try { read = readPolicyFile(source); } catch { return { locked: {}, failsafe: [] }; }
  const all = sift(read, shape);
  const locked: Obj = {};
  applyFailsafe(locked, Object.keys(FAILSAFE).filter((slot) => {
    const [section, key] = slot.split('.');
    const sec = all.locked[section];
    return isObj(sec) && sec[key] === FAILSAFE[slot][0];
  }));
  return { locked, failsafe: all.failsafe };
}

function readPolicy(source: string, shape: Obj, cachedOnly: boolean): Policy {
  let read: ReturnType<typeof readPolicyFile>;
  let unverified = false;
  try {
    // 열 수 없는 파일을 "확인 도구가 막혔다"고 알리지 않게 먼저 열어 본다
    try { closeSync(openSync(source, 'r')); } catch (err) { throw openError(err); }
    const state = isMachineSpot(source) ? machinePolicyState(source, process.platform, readOwnerSddl, Date.now(), cachedOnly ? readOwnerSddlAsync : undefined) : 'ok';
    if (state === 'unknown') {
      unverified = true;
      throw new Error('파일의 소유자·권한을 확인하지 못해 아직 적용하지 않았습니다(확인에 쓰는 PowerShell 이 막혔거나 응답이 늦습니다). 잠시 뒤 다시 확인합니다. 계속 이 문장이 보이면 배포 안내 문서대로 설치 폴더에 정책 파일을 두세요');
    }
    if (state === 'bad') {
      throw new Error(process.platform === 'win32'
        ? '파일이나 그 폴더의 소유자가 관리자(Administrators)·SYSTEM이 아니거나, 일반 사용자가 고칠 수 있는 권한이 있어 적용하지 않았습니다. 관리자 권한 명령 프롬프트에서 폴더를 새로 만들어 파일을 넣고 쓰기는 관리자·SYSTEM만, 읽기는 사용자(Users)에게도 허용하세요(배포 안내 문서의 명령 참고)'
        : '파일 소유자가 root가 아니거나 다른 사용자가 고칠 수 있어 적용하지 않았습니다. sudo chown root 와 chmod 644(폴더는 755)로 맞추세요');
    }
    read = readPolicyFile(source);
  } catch (err) {
    const kept = lastGood.get(source);
    if (kept && (err as { unopened?: boolean }).unopened) {
      const why = `${source}: ${(err as Error).message}. 그때까지 앞서 읽은 값을 그대로 적용합니다`;
      logger.warn(`[policy] ${why}`);
      return { ...kept, problems: [why, ...(kept.problems ?? [])] };
    }
    lastGood.delete(source);
    // 소유자·권한을 믿지 못해도(확인 못 함·나쁨) "더 조이는" 고정값은 적용한다: AI 끔, 폐쇄망 모드 켬, 구독 프로그램 금지, 보내기 전 가리기.
    // 누가 심은 파일이어도 조이는 값은 해가 없고, 안 그러면 확인 도구가 늦은 PC 에서 기관이 고정한 폐쇄망 모드가 풀린 채 문서가 밖으로 나갈 수 있다
    const { locked, failsafe } = isMachineSpot(source) ? tightenOnly(source, shape) : { locked: {}, failsafe: [] };
    const lockedPaths = leafPaths(locked);
    const error = `${(err as Error).message}${lockedPaths.length ? `. 다만 더 조이는 고정값(${lockedPaths.map((s) => FAILSAFE[s][1]).join('·')})은 적용했습니다` : ''}`;
    logger.error(`[policy] 기관 배포 설정을 읽지 못해 무시합니다: ${source}: ${error}`);
    return { source, defaults: {}, locked, lockedPaths, error, ...(failsafe.length ? { failsafe } : {}), ...(unverified ? { unverified: true } : {}) };
  }
  const { notice, defaults, locked, problems, failsafe } = sift(read, shape);
  const lockedPaths = leafPaths(locked);
  logger.info(`[policy] 기관 배포 설정 적용: ${source} (기본값 ${leafPaths(defaults).length}개, 고정 ${lockedPaths.length}개)`);
  const good: Policy = { source, notice, defaults, locked, lockedPaths, ...(problems.length ? { problems } : {}), ...(failsafe.length ? { failsafe } : {}) };
  lastGood.set(source, good);
  return good;
}

/** 읽은 정책에서 쓸 값만 고른다. problems: 버린 값, failsafe: 틀린 값 대신 가장 조이는 값으로 고정한 칸 */
function sift({ value: raw, repeats, clashes }: ReturnType<typeof readPolicyFile>, shape: Obj): { notice?: string; defaults: Obj; locked: Obj; problems: string[]; failsafe: string[] } {
  // 버린 값은 화면에도 알린다(설정의 기관 배포 설정 안내): 로그에만 남기면 고정한 값이 왜 안 먹는지 담당자가 알 길이 없었다
  const problems: string[] = [];
  const drop = (path: string, why: string) => { logger.warn(`[policy] ${path} 무시: ${why}`); problems.push(`${path}: ${why}`); };
  /** 값은 쓰되 담당자에게 알릴 것 */
  const note = (path: string, why: string) => { logger.warn(`[policy] ${path}: ${why}`); problems.push(`${path}: ${why}`); };
  const failsafe: string[] = [];
  for (const path of repeats) if (!clashes.includes(path)) note(path, '같은 이름을 두 번 적음. 두 곳을 합쳐 적용했으니 한 곳에만 적으세요');
  for (const path of clashes) {
    // 보안 칸을 서로 다른 값으로 두 번 고정했으면 어느 쪽이 맞는지 모른다 → 조이는 값으로
    const slot = path.startsWith('locked.') ? path.slice('locked.'.length) : '';
    const safe = FAILSAFE[slot];
    if (safe) failsafe.push(slot);
    note(path, `같은 이름을 서로 다른 값으로 두 번 적음. ${safe ? `대신 가장 조이는 값(${safe[1]})으로 고정함` : '뒤의 값을 씀'}. 한 곳에만 적으세요`);
  }
  /** 고정 묶음 자체를 못 읽으면(이름 철자·대소문자가 틀림, 묶음이 아님) 고정이 하나도 안 걸려 사용자 값이 그대로 쓰였다(64차):
   *  기관이 무엇을 고정하려 했는지 모르니 FAILSAFE 네 칸을 모두 가장 조이는 값으로 */
  const allSafe = Object.keys(FAILSAFE);
  const allSafeText = allSafe.map((s) => FAILSAFE[s][1]).join('·');
  const part = (name: 'defaults' | 'locked'): Obj => {
    if (raw[name] === undefined) return {};
    if (isObj(raw[name])) return pick(raw[name] as Obj, shape, name, drop, failsafe, note);
    if (name === 'locked') {
      failsafe.push(...allSafe);
      drop(name, `{ } 묶음이 아님. 무엇을 고정하려 했는지 몰라 가장 조이는 값(${allSafeText})으로 고정함`);
      return {};
    }
    drop(name, '{ } 묶음이 아님');
    return {};
  };
  for (const k of Object.keys(raw)) {
    if (['version', 'notice', 'defaults', 'locked'].includes(k)) continue;
    if (editDistance(k, 'locked') <= 2) {
      failsafe.push(...allSafe);
      drop(k, `없는 항목. "locked" 와 철자가 가까워 고정 묶음으로 보고 가장 조이는 값(${allSafeText})으로 고정함. 이름을 "locked" 로 고치세요`);
    } else drop(k, '없는 항목');
  }
  if (raw.notice !== undefined && typeof raw.notice !== 'string') drop('notice', '글자여야 함');
  const notice = typeof raw.notice === 'string' && raw.notice.trim() ? raw.notice.trim() : undefined;
  const defaults = part('defaults');
  const locked = part('locked');
  const pins = [...new Set(failsafe)];
  applyFailsafe(locked, pins);
  return { notice, defaults, locked, problems, failsafe: pins };
}

/** 설정 로더 — 앱 데이터 폴더의 settings.json, 원자적 쓰기
 *
 * 위치: KORDOC_AI_DATA_DIR(Tauri 가 OS 앱 데이터 폴더를 넘김) → 없으면 OS 기본 경로.
 * v1(YAML, %APPDATA%/com.kordoc-ai.app/config/settings.yaml) 이 있으면 키·출력 폴더만 옮겨 온다.
 * 적용 순서: 기본값 < 기관 배포 설정 defaults < 사용자 값(settings.json) < 기관 배포 설정 locked (policy.ts).
 * settings.json 에는 사용자가 정한 값만 쓴다 — 고정값·기관 기본값을 굳혀 두지 않아야 정책을 고치거나 빼면 그대로 따라간다.
 */

import { readFileSync, existsSync, mkdirSync, chmodSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { homedir, totalmem } from 'node:os';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { Settings } from '../types/index.js';
import { logger } from './logger.js';
import { renameRetry } from './rename.js';
import { checkValue, fileMark, FORBIDDEN_KEYS, isObj, loadPolicy, onMachinePolicyChange, policyCandidates, recheckMachinePolicies, type Policy } from './policy.js';
import { hasSecretKey, isSealed, seal, unseal } from './secret-box.js';

export const DEFAULT_SETTINGS: Settings = {
  version: 2,
  ai: {
    provider: 'none',
    // 메모리 8GB 이하 PC 는 4천 토큰. 8천이면 4B 모델이 4.4GB(실측)라 한글·브라우저와 같이 쓰기 빠듯하다
    embedded: { model_path: '', context_size: totalmem() <= 8 * 1024 ** 3 ? 4096 : 8192, gpu: 'auto' },
    openai: { base_url: 'http://127.0.0.1:11434/v1', api_key: '', model: '', vision_model: '' },
    gemini: { api_key: '', model: 'gemini-3.8-flash' },
    anthropic: { api_key: '', model: 'claude-opus-5-5' },
    local: { base_url: 'http://127.0.0.1:11434/v1', api_key: '', model: '' },
    claude_code: { model: '', cli_path: '' },
    codex: { model: '', cli_path: '' },
    gemini_cli: { model: '', cli_path: '' },
    allow_subscription: false,
    redact_before_cloud: true,
    timeout_ms: 180_000,
  },
  privacy: { offline: false },
  org: {
    name: '', dept: '', position: '', person: '', phone: '', fax: '', email: '', address: '', homepage: '',
    approval_line: [], agency: '', seal_image: '', doc_number_prefix: '', holidays: [],
  },
  // 결과는 원본과 다른 폴더에 (원본 보호). 사용자가 비우면(설정의 "원래대로") 원본 옆
  convert: { output_dir: join(existsSync(join(homedir(), 'Documents')) ? join(homedir(), 'Documents') : homedir(), 'KorDoc AI 결과'), ocr: 'auto', backup_dir: '' },
  general: { log_level: 'info' },
  impact: { baselines: {} },
  law: { oc: '' },
  receipt: { template_path: '', template_name: '', columns: [] },
};

/** 앱 데이터 폴더 (설정·모델·로그) */
export function dataDir(): string {
  const env = process.env.KORDOC_AI_DATA_DIR;
  if (env && env.trim()) return env;
  return defaultDataDir();
}

/** OS 기본 앱 데이터 폴더 (앱은 Tauri 가 이 자리를 KORDOC_AI_DATA_DIR 로 넘기고, MCP 엔진은 넘기지 않아 이 자리를 쓴다) */
function defaultDataDir(): string {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'com.kordoc-ai.app');
  }
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'com.kordoc-ai.app');
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'com.kordoc-ai.app');
}

const configPath = () => join(dataDir(), 'settings.json');

type Obj = Record<string, unknown>;

let cached: Settings | null = null;
/** 사용자가 정한 값 — settings.json 그대로 (없으면 v1 이관분) */
let user: Obj = {};
let policy: Policy | null = null;
/** 깨진 설정 파일 표지 (화면이 되살리기를 안내한다) */
type Broken = NonNullable<Settings['broken']>;
/** 깨져 옆으로 옮긴 설정 파일. 새로 저장하면(persist) 없앤다 */
let brokenMark: Broken | null = null;
/** 설정 파일이 있는데 읽지 못해(권한) 폐쇄망 모드만 켠 기본값으로 열었다. 파일에 적지 않고, 다시 읽히면 없앤다 */
let unreadMark: Broken | null = null;
/** 마지막으로 읽어 낸 설정 파일 자리: 잠깐 못 읽을 때 앞서 읽은 값을 그대로 쓰는 것은 같은 파일일 때만 */
let readFrom = '';
/** API 키가 든 구획 — settings.json 에는 secret-box 로 암호화해 쓴다(Windows) */
const KEY_SECTIONS = ['openai', 'gemini', 'anthropic', 'local'] as const;
/** 풀지 못한 암호문(키가 바뀜 등) — 빈 칸으로 쓰되 파일에서는 지우지 않는다(사용자가 새 키를 넣기 전까지) */
const unreadable = new Map<string, string>();

const aiSection = (o: Obj, k: string): Obj | undefined => {
  const ai = isObj(o.ai) ? o.ai : undefined;
  return ai && isObj(ai[k]) ? (ai[k] as Obj) : undefined;
};

/** 비밀 값 자리: settings.json 에는 secret-box 로 암호화해 쓴다(Windows). 법제처 아이디(law.oc)도: 남의 아이디로 법제처
 *  사용량을 쓸 수 있는 값인데 평문으로 남았다(로그 요약은 이미 가렸다) */
const SECRET_SLOTS: Array<{ name: string; parent: string[]; field: string; label: string }> = [
  ...KEY_SECTIONS.map((k) => ({ name: k, parent: ['ai', k], field: 'api_key', label: `${k} API 키` })),
  { name: 'law', parent: ['law'], field: 'oc', label: '법제처 아이디' },
];
const slotOf = (o: Obj, parent: string[], create = false): Obj | undefined => {
  let cur = o;
  for (const k of parent) {
    if (!isObj(cur[k])) { if (!create) return undefined; cur[k] = {}; }
    cur = cur[k] as Obj;
  }
  return cur;
};

/** 읽은 사용자 값의 암호문을 푼다. 평문 값이 남아 있고 암호화할 수 있으면 true(다시 저장해 암호화) */
/** 파일에 암호문(enc:v1)이 있었다: 이 PC 는 비밀 값을 암호화해 쓰는 곳이다 */
let sealedOnDisk = false;
/** 파일에 평문으로 있던 비밀 값(자리 이름 → 값). 키를 못 받은 실행에서도 이 값을 그대로 다시 쓰는 것은 막지 않는다:
 *  파일이 더 나빠지지 않는데 막으면 예전 판이 평문으로 쓴 법제처 아이디 하나로 비밀 값과 상관없는 저장까지 모두 실패했다 */
const plainOnDisk = new Map<string, string>();

function openSecrets(o: Obj): boolean {
  unreadable.clear();
  plainOnDisk.clear();
  sealedOnDisk = false;
  let plain = false;
  for (const slot of SECRET_SLOTS) {
    const sec = slotOf(o, slot.parent);
    const v = sec?.[slot.field];
    if (!sec || typeof v !== 'string' || !v) continue;
    if (!isSealed(v)) { plain = true; plainOnDisk.set(slot.name, v); continue; }
    sealedOnDisk = true;
    const opened = unseal(v);
    if (opened === null) {
      unreadable.set(slot.name, v);
      sec[slot.field] = '';
      // 키가 없는 실행(MCP 엔진은 암호 키를 받지 못한다)과 키가 바뀐 것을 나눠 적는다
      logger.warn(hasSecretKey() ? `[config] 저장한 ${slot.label}를 풀지 못했습니다(이 PC 의 암호 키가 바뀜). 설정에서 다시 넣으세요` : `[config] 이번 실행에는 이 PC 의 암호 키가 없어 저장한 ${slot.label}를 풀지 못했습니다`);
    } else sec[slot.field] = opened;
  }
  return plain && hasSecretKey();
}

/** 저장한 비밀 값을 풀지 못한 까닭: no-key(이번 실행에 이 PC 의 암호 키가 없음: MCP 엔진, 자격 증명 관리자를 못 읽음) · changed(키가 바뀜).
 *  풀었거나 저장한 값이 없으면 null. 빈 칸이 "넣지 않음"인지 "못 풂"인지 안내를 가른다 */
export function secretUnreadable(name: 'law' | (typeof KEY_SECTIONS)[number]): 'no-key' | 'changed' | null {
  return unreadable.has(name) ? (hasSecretKey() ? 'changed' : 'no-key') : null;
}

/** 파일에 쓸 모양: 비밀 값은 암호화, 풀지 못한 암호문은 새 값이 없으면 그대로 */
function sealedForFile(o: Obj): Obj {
  const out = structuredClone(o);
  for (const slot of SECRET_SLOTS) {
    const sec = slotOf(out, slot.parent);
    const v = sec?.[slot.field];
    if (sec && typeof v === 'string' && v) {
      // 암호화해 쓰던 PC 에서 이번에 키를 못 받았으면(자격 증명 관리자를 잠깐 못 읽음) 새로 넣은 키를 평문으로 쓰지 않는다:
      // 알림 없이 평문으로 남았다. 파일에 이미 평문으로 있던 같은 값은 그대로 다시 쓴다(막으면 상관없는 저장까지 실패)
      if (sealedOnDisk && !isSealed(v) && !hasSecretKey() && plainOnDisk.get(slot.name) !== v) throw new Error(`이 PC 의 암호 키를 읽지 못해 ${slot.label}를 안전하게 저장할 수 없습니다. 앱을 다시 켠 뒤 다시 넣으세요.`);
      sec[slot.field] = seal(v);
      unreadable.delete(slot.name);
    }
    else if (unreadable.has(slot.name)) slotOf(out, slot.parent, true)![slot.field] = unreadable.get(slot.name);
  }
  return out;
}

/** 목록 칸의 항목 꼴 (설정 경로 → 검사). 결재선은 직위 글자, 지출조서 칸 대응은 머리 칸·넣을 값 글자 */
/** 목록 항목 글의 상한(직위·쉬는 날 한 줄·머리 칸 이름) */
const MAX_ITEM_TEXT = 200;
const itemText = (x: unknown) => typeof x === 'string' && x.length <= MAX_ITEM_TEXT;
const ITEM_OK: Record<string, (x: unknown) => boolean> = {
  'org.approval_line': itemText,
  // 더 쉬는 날("2026-12-24 기관 휴무" 줄): 빠져 있어 글자 아닌 항목·1MB 한 줄도 그대로 들어갔다(64차)
  'org.holidays': itemText,
  'receipt.columns': (x) => isObj(x) && itemText(x.header) && itemText(x.field),
};
/** 저장 오류 문장에 쓰는 목록 칸 이름 */
const LIST_NAME: Record<string, string> = { 'org.approval_line': '결재선', 'org.holidays': '더 쉬는 날', 'receipt.columns': '지출조서 칸 대응' };
const KIND: Record<string, string> = { string: '글자', number: '숫자', boolean: 'true·false' };
/** 설정 한 칸 글의 상한(경로·주소·이름 모두 이 안이다)과 목록 칸(결재선·지출조서 칸 대응·더 쉬는 날)의 항목 수 상한 */
const MAX_TEXT = 4_096;
const MAX_ITEMS = 100;

/** 기본값과 꼴이 다른 값은 버린다 (그 자리는 기본값으로). 묶음({ }) 자리에 묶음이 아닌 값, 목록 자리에 목록이 아니거나 항목 꼴이 틀린 값,
 *  글자·숫자·참거짓 칸에 다른 타입. 손으로 고친 settings.json 의 "openai": null 하나로 get_settings 가 TypeError 를 내 설정 화면이 열리지 않았고,
 *  결재선을 글자로 적거나 문서번호 앞부분이 null 이면 서식 칸 채우기·기안문 결문이 TypeError 로 실패했다.
 *  tooBig: 저장 요청을 볼 때 받는다. 상한을 넘거나 항목 꼴이 틀린 목록·긴 글은 버리지 않고 여기에 사람이 읽을 문장을 적는다
 *  (예전엔 "더 쉬는 날" 101줄 저장이 성공 응답인데 목록째 버려져 앞 1줄만 남았다, 64차) */
function dropBadShapes(o: Obj, shape: Obj, at = '', tooBig?: string[]): Obj {
  const out: Obj = {};
  // 기본값이 빈 묶음인 자리는 자유 키 맵(impact.baselines: 일 종류 → 분)
  const free = !!at && !Object.keys(shape).length;
  for (const [k, v] of Object.entries(o)) {
    const path = at + k;
    const d = shape[k];
    const bad = (what: string, then = '기본값으로 씁니다') => logger.warn(`[config] 설정의 ${path} 가 ${what} 아니라 ${then}`);
    // 꼴은 맞아도 뜻이 틀린 값(정해진 값 밖·범위 밖, policy checkValue)은 그 자리를 기본값으로: AI 시간 상한 0 이면 모든 AI 가 1ms 안에 실패했다
    const keep = (val: unknown) => {
      const c = checkValue(path, val);
      if ('why' in c) logger.warn(`[config] 설정의 ${path} 값을 쓰지 않고 기본값으로 씁니다: ${c.why}`);
      else out[k] = c.value;
    };
    if (free) {
      if (typeof v === 'number' && Number.isFinite(v)) keep(v);
      else bad('숫자가');
    } else if (isObj(d)) {
      if (isObj(v)) out[k] = dropBadShapes(v, d, `${path}.`, tooBig);
      else bad('{ } 묶음이');
    } else if (Array.isArray(d)) {
      const name = LIST_NAME[path] ?? path;
      if (Array.isArray(v) && v.length > MAX_ITEMS) {
        bad(`${MAX_ITEMS}개까지의 목록이`);
        tooBig?.push(`${name}은(는) ${MAX_ITEMS}개까지 넣을 수 있습니다(지금 ${v.length.toLocaleString('en-US')}개). 줄여서 다시 저장하세요.`);
      } else if (Array.isArray(v) && v.every(ITEM_OK[path] ?? (() => true))) out[k] = v;
      else {
        bad('맞는 꼴의 목록이');
        const at = Array.isArray(v) ? v.findIndex((x) => !(ITEM_OK[path] ?? (() => true))(x)) : -1;
        if (at >= 0) tooBig?.push(`${name}의 ${at + 1}번째 항목이 글자가 아니거나 ${MAX_ITEM_TEXT}자를 넘습니다. 고쳐서 다시 저장하세요.`);
      }
    } else if (typeof v === 'string' && v.length > MAX_TEXT) {
      // 손으로 고친 settings.json 의 아주 큰 값(주소 2MB·결재선 2만 칸)에 설정 화면이 4.8초 멈추고 DOM 이 30만 개였다
      bad(`${MAX_TEXT.toLocaleString('en-US')}자 아래의 글이`);
      tooBig?.push(`${path} 칸 글이 ${MAX_TEXT.toLocaleString('en-US')}자를 넘습니다(지금 ${v.length.toLocaleString('en-US')}자). 줄여서 다시 저장하세요.`);
    } else if (d !== undefined && typeof v !== typeof d) {
      // 폐쇄망 모드 자리의 틀린 값은 켬으로 둔다(조이는 쪽): 손으로 "true" 처럼 적은 사람의 폐쇄망 모드가 풀리지 않게
      if (path === 'privacy.offline') { out[k] = true; bad(`${KIND.boolean}가`, '폐쇄망 모드를 켭니다'); }
      else bad(`${KIND[typeof d] ?? typeof d}가`);
    } else keep(v);
  }
  return out;
}

/** v1 설정 파일 자리. 앱과 MCP 엔진(데이터 폴더가 OS 기본 자리)은 v1 이 쓰던 자리(%APPDATA%, 없으면 홈 아래 AppData/Roaming: v1 은 맥에서도 이렇게 찾았다).
 *  다른 데이터 폴더를 준 실행(시험·개발 중계·게이트)은 그 폴더의 config/settings.yaml (Windows 실사용과 같은 짜임): 실제 홈의 v1 설정을 읽어
 *  "v1 설정 이관"을 기록하고 그 출력 폴더·키로 돌았고, 옮긴 뒤 키 지우기가 그 파일을 고쳐 썼다 */
const v1Path = () => {
  const dir = process.env.KORDOC_AI_DATA_DIR?.trim();
  const norm = (p: string) => resolve(p).normalize('NFC').toLowerCase();
  if (dir && norm(dir) !== norm(defaultDataDir())) return join(dir, 'config', 'settings.yaml');
  return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'com.kordoc-ai.app', 'config', 'settings.yaml');
};

/** 이번 읽기에서 v1 YAML 의 Gemini 키를 옮겼다. 새 설정 파일에 (암호화해) 쓴 뒤 YAML 의 평문 키를 지운다 */
let v1KeyMigrated = false;

/** v1 YAML 의 평문 키를 지운다 (새 설정에 옮겨 쓴 뒤에만: 쓰기 전에 지우면 그사이 꺼졌을 때 키를 잃는다) */
function scrubV1Key(): void {
  const v1 = v1Path();
  try {
    const old = parseYaml(readFileSync(v1, 'utf-8')) as { gemini?: { api_key?: string } } | null;
    if (!old?.gemini?.api_key) return;
    delete old.gemini.api_key;
    const tmp = `${v1}.${process.pid}.tmp`;
    writeFileSync(tmp, stringifyYaml(old), { mode: 0o600 });
    renameSync(tmp, v1);
    logger.info('[config] v1 설정 파일의 평문 API 키를 지웠습니다(새 설정에 옮김)');
  } catch (err) {
    logger.warn(`[config] v1 설정 파일의 키를 지우지 못했습니다: ${(err as NodeJS.ErrnoException).code ?? err}`);
  }
}

/** v1 YAML 에 평문 키가 아직 있고, 그 키가 새 설정에 옮겨져 있다(같은 값). 이관한 읽기에서 지우기를 못 했으면(백신이 쥠·읽기 전용 폴더)
 *  settings.json 이 생긴 뒤로는 v1 을 다시 보지 않아 평문 키가 영영 남았다 → 켤 때마다 이것을 보고 다시 지운다 */
function v1KeyLeft(moved: unknown): boolean {
  if (typeof moved !== 'string' || !moved.trim()) return false;
  const v1 = v1Path();
  if (!existsSync(v1)) return false;
  try {
    const old = parseYaml(readFileSync(v1, 'utf-8')) as { gemini?: { api_key?: string } } | null;
    return old?.gemini?.api_key?.trim() === moved.trim();
  } catch {
    return false;
  }
}

/** v1 YAML 에서 쓸 만한 값만 옮김 — 옮긴 값만 둬야 기관 기본값을 가리지 않는다.
 *  깨진 설정 파일을 옆으로 치운 적이 있으면 옮기지 않는다 (치운 뒤 다음 실행에 settings.json 이 없어 v1 이관이 다시 돌아,
 *  이 PC 의 내장 AI·폐쇄망 설정이 옛 Gemini 키로 바뀌었다) */
function migrateV1(): Obj | null {
  const v1 = v1Path();
  if (!existsSync(v1)) return null;
  const p = configPath();
  const broken = (() => { try { return readdirSync(dataDir()).some((n) => n.startsWith(`${basename(p)}.broken-`)); } catch { return false; } })();
  if (broken) return null;
  try {
    const old = parseYaml(readFileSync(v1, 'utf-8')) as {
      gemini?: { api_key?: string; mode?: string };
      convert?: { output_dir?: string };
    };
    const key = old.gemini?.api_key?.trim() ?? '';
    v1KeyMigrated = !!key;
    logger.info(`[config] v1 설정 이관: ${v1}`);
    const out: Obj = {};
    // AI 공급자는 v1 이 Gemini 를 쓰던(mode: online, v1 기본값) 사용자에게만 정한다. v1 오프라인 모드(API 없이 로컬 변환만)를 고른 사용자도
    // 외부 AI 로 켜져 문서가 Google 로 나갔다 → 키만 옮긴다. 기관 배포 설정이 공급자를 정했으면(내부 AI 서버 등) 옮긴 값이 그것을 가리지 않게 정하지 않는다
    const offline = String(old.gemini?.mode ?? '').trim().toLowerCase() === 'offline';
    const byPolicy = [policy?.defaults, policy?.locked].some((l) => l && isObj(l.ai) && Object.hasOwn(l.ai, 'provider'));
    if (key) out.ai = { ...(offline || byPolicy ? {} : { provider: 'gemini' }), gemini: { api_key: key } };
    if (old.convert?.output_dir) out.convert = { output_dir: old.convert.output_dir };
    return out;
  } catch {
    return null;
  }
}

let lastRetry = 0;
/** 다시 읽기 간격: 3초에서 시작해 실패할 때마다 두 배, 1분까지 (권한이 깨져 계속 못 읽는 PC 에서 3초마다 경고 줄이 쌓였다) */
let retryGap = 3000;

export function getSettings(): Readonly<Settings> {
  // 처음 읽을 때 설정 파일을 잠깐 못 읽어(백신이 쥠 등) 기본값으로 열렸으면 간격을 두고 다시 읽는다. 앱 엔진은 reloadIfChanged 를
  // 부르지 않아, 이것이 없으면 사용자가 켠 폐쇄망 모드·기관 정보가 빠진 기본값으로 앱을 끌 때까지 돌았다
  if (cached && loadedAt === -1 && Date.now() - lastRetry > retryGap) {
    lastRetry = Date.now();
    reload();
    if (loadedAt !== -1) {
      retryGap = 3000;
      void import('./net-guard.js').then((m) => m.syncOfflineEnv()).catch(() => undefined);
    } else retryGap = Math.min(retryGap * 2, 60_000);
  }
  if (cached) return cached;
  return reload();
}

let tmpSeq = 0;

/** 미뤄 둔 기관 정책 다시 보기 (간격을 늘려 가며 계속) */
let policyRetries = 0;
let policyTimer: NodeJS.Timeout | null = null;
/** 엔진이 처음 설정을 정할 때만 정책 권한을 동기로 확인한다(그 전에 요청을 받으면 안 된다). 그 뒤는 기억한 판정 + 뒤에서 비동기 확인 */
let policyReady = false;

/** 뒤에서 다시 본 정책 판정이 바뀌면(확인 못 함 → 믿음 등) 설정을 다시 짜고 폐쇄망 환경 표지도 맞춘다 (엔진 시작 때 한 번만 맞추므로) */
onMachinePolicyChange(() => {
  reload();
  void import('./net-guard.js').then((m) => m.syncOfflineEnv()).catch(() => undefined);
});

/** 권한 확인을 못 해 미뤄 둔 기관 정책은 잠시 뒤 다시 본다. 느린 PC 에서 확인 도구의 첫 실행이 늦었다고
 *  앱을 끌 때까지 기관이 고정한 폐쇄망 모드·AI 서버 주소가 풀려 있으면 안 된다
 *  (그동안에도 폐쇄망 모드 같은 조이는 고정값은 적용돼 있다: policy.ts tightenOnly). 간격을 늘려 가며 계속 본다(1분 → 최대 15분).
 *  확인은 비동기(PowerShell 을 기다리는 동안 엔진이 멈추지 않는다). 판정이 바뀌면 onMachinePolicyChange 가 설정을 다시 짠다 */
function schedulePolicyRecheck(): void {
  if (!policy?.unverified || policyTimer) return;
  const wait = Math.min(60_000 * 2 ** policyRetries, 15 * 60_000);
  policyRetries++;
  policyTimer = setTimeout(() => {
    void recheckMachinePolicies().catch(() => undefined).then(() => {
      policyTimer = null;
      schedulePolicyRecheck(); // 아직 확인하지 못했으면 다음 차례 (설정 파일을 잠깐 못 읽어도 사슬이 끊기지 않게 여기서 잇는다)
    });
  }, wait);
  policyTimer.unref();
}

/** 읽은 설정 파일의 고친 시각 — 다른 프로세스가 그 뒤에 바꿨는지 본다 */
let loadedAt: string | -1 = '';
/** 설정 파일과 기관 정책 후보 파일들의 수정 시각·크기. 정책 파일도 본다: MCP 엔진은 AI 프로그램을 끌 때까지 돌아, 그사이 관리자가
 *  배포한 폐쇄망 고정 정책을 읽지 않고 문서 본문을 외부 AI 로 계속 넘겼다 */
const fileStamp = (): string => [configPath(), ...policyCandidates()].map(fileMark).join('|');

/** 앱 엔진이 받은 정책 변수(KORDOC_AI_POLICY)의 자리를 적어 두는 파일 (앱 데이터) */
const policyNote = () => join(dataDir(), 'policy-path.txt');

/** 앱 엔진이 켤 때: 정책 변수가 가리키는 자리를 앱 데이터에 적고, 변수가 없으면 지운다. AI 프로그램은 정해진 환경 변수만 자식에게 넘겨
 *  MCP 엔진은 이 변수를 받지 못했다: 앱에서는 "기관에서 정함"으로 잠긴 가리기·폐쇄망 모드가 MCP 쪽에서 말없이 풀렸다(65차).
 *  등록에도 변수를 적지만(mcp-setup) 정책이 오기 전에 한 등록에는 없다 */
export function noteAppPolicy(): void {
  const path = process.env.KORDOC_AI_POLICY?.trim();
  try {
    if (!path) { rmSync(policyNote(), { force: true }); return; }
    mkdirSync(dataDir(), { recursive: true });
    // 옆에 쓴 뒤 바꿔 넣는다: 그 자리에 바로 쓰면 쓰는 사이나 디스크가 찼을 때 MCP 엔진이 빈 파일을 본다
    const tmp = `${policyNote()}.${process.pid}.tmp`;
    writeFileSync(tmp, resolve(path), { mode: 0o600 });
    renameSync(tmp, policyNote());
  } catch (err) {
    logger.warn(`[config] 기관 정책 자리를 적지 못했습니다: ${(err as NodeJS.ErrnoException).code ?? err}`);
  }
}

/** MCP 엔진이 떴을 때 받은 정책 변수. undefined 면 앱 엔진(따라가지 않음) */
let ownPolicyEnv: string | undefined;

/** MCP 엔진: 앱이 적어 둔 정책 자리를 따른다(앱이 적은 것이 없으면 등록에 적힌 변수). 도는 중에 앱이 바꿔도 따르게 설정을 다시 볼 때마다 읽는다 */
export function followAppPolicy(): void {
  ownPolicyEnv ??= process.env.KORDOC_AI_POLICY ?? '';
  let path = ownPolicyEnv;
  try {
    const noted = readFileSync(policyNote(), 'utf-8').trim();
    if (!noted) return; // 빈 파일은 "정책 없음"(파일이 없음)이 아니라 덜 쓴 것이다: 지금 자리를 그대로 둔다
    path = noted;
  } catch (err) {
    // 있는데 못 읽었으면 지금 자리를 그대로 둔다 (정책이 풀리지 않게)
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return;
  }
  if (path) process.env.KORDOC_AI_POLICY = path; else delete process.env.KORDOC_AI_POLICY;
}

/** 다른 프로세스(앱)가 설정 파일을 바꿨거나 기관 정책 파일이 바뀌었으면 다시 읽는다. MCP 서버는 따로 뜬 프로세스라, 앱에서 폐쇄망 모드를 켜거나
 *  AI 를 바꿔도 처음 읽은 설정으로 계속 돈다 → 도구를 부를 때마다 이것으로 확인한다. 다시 읽었으면 true */
export function reloadIfChanged(): boolean {
  if (ownPolicyEnv !== undefined) followAppPolicy();
  if (!cached || fileStamp() === loadedAt) return false;
  reload();
  return true;
}

export function reload(): Settings {
  const p = configPath();
  loadedAt = fileStamp();
  // 기관 정책을 먼저 본다: v1 이관이 정책이 정한 AI 공급자를 가리지 않게(migrateV1)
  policy = pinKeyedUrls(loadPolicy(POLICY_SHAPE, { cachedOnly: policyReady }));
  policyReady = true;
  schedulePolicyRecheck();
  let loaded: unknown = {};
  /** 설정 파일을 잠깐 못 읽어 앞서 읽은 사용자 값을 그대로 쓴다 (기관 정책은 그래도 다시 본다) */
  let keepUser = false;
  // 있는지 볼 수 없는 것(앱 데이터 폴더의 권한)은 없는 것이 아니다: 아래 읽기가 실패해 "읽지 못함"으로 간다
  const hadFile = fileMark(p) !== '-';
  if (hadFile) {
    let text: string | null = null;
    try {
      text = readFileSync(p, 'utf-8');
    } catch (err) {
      // 잠깐 못 읽은 것(다른 프로세스가 바꿔 넣는 중·백신이 쥠)은 깨진 것이 아니다. 여기서 파일을 옮기면 앱의 설정이 통째로 사라진다
      // → 앞서 읽은 값이 있으면 그대로 쓰고(다음 확인 때 다시 읽게 표시), 처음이면 이번만 기본값으로 연다
      logger.warn(`[config] 설정 파일을 읽지 못했습니다(파일은 그대로 둠): ${(err as NodeJS.ErrnoException).code ?? err}`);
      loadedAt = -1;
      if (cached && readFrom === p && !unreadMark) keepUser = true;
      else {
        // 처음부터 못 읽었다(권한 000·다른 계정 소유): 빈 기본값으로 알림 없이 열려 사용자가 켠 폐쇄망 모드까지 꺼졌다.
        // 깨진 파일처럼 화면에 알리고, 폐쇄망 모드는 조이는 쪽(켬)으로 둔다. 파일은 옮기지도 덮어쓰지도 않는다(저장은 applyUpdate 가 막는다)
        unreadMark = { file: p, unreadable: true, offline: true };
        loaded = { privacy: { offline: true } };
      }
    }
    if (text !== null) {
      unreadMark = null;
      readFrom = p;
      try {
        // 메모장·PowerShell 로 손본 파일은 앞머리에 BOM 이 붙는다: 그대로 넘기면 깨진 파일로 보고 옆으로 치운다
        loaded = JSON.parse(text.replace(/^\uFEFF/, ''));
        brokenMark = keptMark(loaded);
      } catch {
        // 내용이 깨진 파일을 그대로 두면 다음 저장 한 번에 AI 키·기관 정보가 기본값으로 덮인다 → 옆으로 옮겨 남긴다
        const kept = `${p}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        try { renameSync(p, kept); } catch {
          // 옮기지 못하면(다른 프로그램이 쥠) 읽은 글을 옆에 써 둔다: 다음 저장이 깨진 파일을 덮어 그 안의 값을 잃지 않게
          try { writeFileSync(kept, text, { mode: 0o600 }); } catch { /* 그래도 기본값으로 연다 */ }
        }
        brokenMark = brokenInfo(existsSync(kept) ? kept : p, text);
        if (brokenMark.offline) loaded = { privacy: { offline: true } };
        logger.error(`[config] 설정 파일이 깨져 기본값으로 엽니다 (${basename(brokenMark.file)} 에 남김)${brokenMark.at ? `: ${brokenMark.at}` : ''}`);
      }
    }
  } else {
    unreadMark = null;
    v1KeyMigrated = false;
    // 깨진 파일을 옆으로 옮긴 뒤 아직 새로 저장하지 않았다: 이 엔진이 옮겼든 다른 엔진(MCP)이 옮겼든 화면에 알린다. v1 이관은 하지 않는다
    brokenMark = brokenLeft();
    loaded = brokenMark ? (brokenMark.offline ? { privacy: { offline: true } } : {}) : migrateV1() ?? {};
  }
  if (loadedAt !== -1) retryGap = 3000;
  if (!keepUser) {
    user = isObj(loaded) ? dropBadShapes(loaded, DEFAULT_SETTINGS as unknown as Obj) : {};
    // 깨진 파일 표지는 사용자 값과 함께 settings.json 에 적어 둔다: 학습·키 암호화 같은 내부 저장이 파일을 새로 써도
    // 사용자가 안내를 보기 전에 사라지지 않게(사용자 저장·안내 닫기만 지운다, applyUpdate)
    if (brokenMark) user.broken = { ...brokenMark }; else delete user.broken;
  }
  const migrate = !keepUser && openSecrets(user);
  const s = compose();
  // 예전에 평문으로 저장한 키는 한 번 다시 써서 암호화한다. v1 에서 옮긴 키는 새 설정 파일에 쓴 뒤 v1 YAML 의 평문 키를 지운다
  // (v1 이관 뒤 settings.json 은 암호화돼도 옛 YAML 에 Gemini 키가 평문으로 남았다)
  const fromV1 = v1KeyMigrated;
  v1KeyMigrated = false;
  // 이관 때 못 지운 v1 평문 키: 설정 파일에서 읽은 키와 같으면(옮겨 쓴 것이 확인됨) 다시 지운다
  const leftV1 = !fromV1 && !keepUser && hadFile && v1KeyLeft(slotOf(user, ['ai', 'gemini'])?.api_key);
  if (migrate || fromV1) {
    // 저장 줄에 넣는다: 줄 밖에서 쓰면 바로 뒤 updateSettings 와 바꿔 넣기 차례가 뒤집혀 사용자가 바꾼 값이 파일에서 사라질 수 있다.
    // 쓸 때의 사용자 값(user)을 쓴다: 앞서 줄에 선 저장이 있었으면 그 결과가 들어 있다
    const run = saving.then(() => persist(user)).then(() => { if (fromV1 || leftV1) scrubV1Key(); });
    saving = run.catch((e) => logger.warn(`[config] 키 암호화 저장 실패: ${e}`));
  } else if (leftV1) scrubV1Key();
  return s;
}

/** 깨진 파일의 표지: 틀린 곳(줄·칸만. V8 오류 문장에는 원문 조각, 따옴표가 빠진 API 키 등이 섞인다)과 폐쇄망 모드.
 *  폐쇄망 모드는 깨진 파일에서도 찾아 그대로 켠다: 조이는 값이라 잘못 읽어도 해가 없고, 안 그러면 사용자가 켠 폐쇄망 모드가 알림 없이 풀렸다 */
function brokenInfo(file: string, text: string): Broken {
  let at = '';
  try { JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (err) {
    const m = /line (\d+) column (\d+)/.exec((err as Error).message);
    if (m) at = `${m[1]}번째 줄 ${m[2]}번째 칸 근처`;
  }
  return { file, ...(at ? { at } : {}), ...(/"offline"\s*:\s*true\b/.test(text) ? { offline: true } : {}), ...(text.trim() ? {} : { empty: true }) };
}

/** settings.json 에 적어 둔 깨진 파일 표지 (꼴이 틀리면 없음) */
function keptMark(o: unknown): Broken | null {
  const b = isObj(o) && isObj(o.broken) ? o.broken : null;
  if (!b || typeof b.file !== 'string' || !b.file) return null;
  return {
    file: b.file,
    ...(typeof b.at === 'string' && b.at ? { at: b.at } : {}),
    ...(b.offline === true ? { offline: true } : {}),
    ...(b.empty === true ? { empty: true } : {}),
  };
}

/** settings.json 이 없는데 옆으로 옮긴 깨진 파일이 있다(가장 최근 것). 그 뒤의 저장은 표지를 settings.json 에 함께 적고(keptMark),
 *  되살리면(고친 파일을 settings.json 으로) 표지 없는 파일이라 사라진다 */
function brokenLeft(): Broken | null {
  let last: string | undefined;
  try { last = readdirSync(dataDir()).filter((n) => n.startsWith(`${basename(configPath())}.broken-`)).sort().at(-1); } catch { return null; }
  if (!last) return null;
  const file = join(dataDir(), last);
  try { return brokenInfo(file, readFileSync(file, 'utf-8')); } catch { return { file }; }
}

/** 기관이 고정한 AI 서버 키는 기관이 정한 주소로만 보낸다: 정책이 openai·local 의 api_key 를 고정하고 주소는 고정하지 않았으면
 *  주소도 정책 값(defaults, 없으면 기본 주소)으로 고정한다. 사용자가 주소만 바꾸면 기관 키가 그 주소로 나갔다 */
function pinKeyedUrls(p: Policy | null): Policy | null {
  if (!p) return p;
  let locked = p.locked;
  const paths = [...p.lockedPaths];
  for (const slot of ['openai', 'local'] as const) {
    const sec = aiSection(locked, slot);
    if (typeof sec?.api_key !== 'string' || !sec.api_key || Object.hasOwn(sec, 'base_url')) continue;
    const url = aiSection(p.defaults, slot)?.base_url;
    locked = deepMerge(structuredClone(locked), { ai: { [slot]: { base_url: typeof url === 'string' ? url : DEFAULT_SETTINGS.ai[slot].base_url } } });
    paths.push(`ai.${slot}.base_url`);
  }
  return locked === p.locked ? p : { ...p, locked, lockedPaths: paths };
}

/** 기관 배포 설정으로만 정하는 값 — 띄울 실행 파일 경로. 화면(update_settings)·settings.json 의 값은 쓰지 않는다
 *  (화면이 뚫려도 아무 실행 파일이나 띄우게 되지 않게. 평소에는 자동으로 찾는다) */
const ADMIN_ONLY: ReadonlyArray<[string, string]> = [['claude_code', 'cli_path'], ['codex', 'cli_path'], ['gemini_cli', 'cli_path']];

function dropAdminOnly(layer: Obj): Obj {
  const ai = isObj(layer.ai) ? layer.ai : undefined;
  for (const [section, key] of ADMIN_ONLY) {
    const sec = ai && isObj(ai[section]) ? (ai[section] as Obj) : undefined;
    if (sec && Object.hasOwn(sec, key)) delete sec[key];
  }
  return layer;
}

/** 기관이 주소만 고정했으면, 사용자가 다른 주소에 쓰려고 넣은 키는 그 고정 주소로 보내지 않는다 (기관 기본값에 키가 있으면 그것으로).
 *  주소만 고정값으로 바뀌고 키는 사용자 것이 남아, 사용자의 개인 API 키가 기관 서버로(http 면 평문으로) 나갔다 */
function keepUserKeysHome(s: Obj): void {
  const norm = (u: unknown) => (typeof u === 'string' ? u.trim().replace(/\/+$/, '').toLowerCase() : '');
  for (const slot of ['openai', 'local'] as const) {
    const locked = policy?.locked ? aiSection(policy.locked, slot) : undefined;
    const mine = aiSection(user, slot);
    if (typeof locked?.base_url !== 'string' || typeof locked.api_key === 'string' || typeof mine?.api_key !== 'string' || !mine.api_key) continue;
    const orgDefaults = policy?.defaults ? aiSection(policy.defaults, slot) : undefined;
    const keyedFor = typeof mine.base_url === 'string' ? mine.base_url : orgDefaults?.base_url ?? DEFAULT_SETTINGS.ai[slot].base_url;
    if (norm(keyedFor) === norm(locked.base_url)) continue;
    const org = orgDefaults?.api_key;
    const sec = aiSection(s, slot);
    if (sec) sec.api_key = typeof org === 'string' ? org : '';
  }
}

/** AI 주소·모델 이름의 앞뒤 빈칸을 뗀다. 화면은 저장할 때 다듬지만 손으로 고친 settings.json·기관 배포 설정의
 *  "http://10.0.0.5:8000/v1 " 은 "/v1%20/chat/completions" 라는 없는 주소를, "gemma4 " 는 서버에 없는 모델을 불렀다 */
function tidyAi(s: Obj): void {
  if (!isObj(s.ai)) return;
  for (const sec of Object.values(s.ai)) {
    if (!isObj(sec)) continue;
    for (const k of ['base_url', 'model', 'vision_model']) if (typeof sec[k] === 'string') sec[k] = (sec[k] as string).trim();
  }
}

/** 기본값 < 기관 기본값 < 사용자 값 < 기관 고정값, 그리고 화면용 policy 표지 */
function compose(): Settings {
  let s = structuredClone(DEFAULT_SETTINGS) as unknown as Obj;
  for (const layer of [policy?.defaults, dropAdminOnly(structuredClone(user)), policy?.locked]) if (layer) s = deepMerge(s, structuredClone(layer));
  keepUserKeysHome(s);
  tidyAi(s);
  // 이 판이 모르는 구획은 화면에 보내지 않는다(파일에는 그대로 남겨 다음 판이 읽는다): 손으로 넣은 20만 칸 묶음이 설정 화면까지 갔다.
  // settings.json 을 손으로 고쳐 넣은 표지(policy·broken)도 버린다
  for (const k of Object.keys(s)) if (!Object.hasOwn(DEFAULT_SETTINGS, k)) delete s[k];
  delete s.broken;
  if (unreadMark) s.broken = { ...unreadMark };
  else if (brokenMark) s.broken = { ...brokenMark };
  if (policy) {
    s.policy = {
      source: policy.source,
      ...(policy.notice ? { notice: policy.notice } : {}),
      locked: [...policy.lockedPaths],
      ...(policy.error ? { error: policy.error } : {}),
      ...(policy.problems?.length ? { problems: [...policy.problems] } : {}),
      ...(policy.failsafe?.length ? { failsafe: [...policy.failsafe] } : {}),
    };
  }
  cached = Object.freeze(s as unknown as Settings);
  return cached;
}

export function getConfig<K extends keyof Settings>(section: K): Settings[K] {
  return getSettings()[section];
}

const ALLOWED_SECTIONS = new Set(['ai', 'privacy', 'org', 'convert', 'general', 'impact', 'law', 'receipt']);
/** 기관 배포 설정이 정할 수 있는 모양 — 허용 구획의 기본값 */
const POLICY_SHAPE: Obj = Object.fromEntries([...ALLOWED_SECTIONS].map((k) => [k, DEFAULT_SETTINGS[k as keyof Settings]]));
const SECRET_FIELDS = ['api_key'];

/** 프론트로 보낼 때 키 마스킹 */
export function maskSecrets(settings: Readonly<Settings>): Settings {
  const s = structuredClone(settings) as Settings;
  for (const p of ['openai', 'local', 'gemini', 'anthropic'] as const) {
    const k = s.ai[p].api_key;
    if (k && k.trim()) s.ai[p].api_key = k.length > 4 ? `${k.slice(0, 4)}****` : '****';
  }
  // 기관이 고정한 법제처 아이디는 여럿이 같이 쓰는 기관 값이라 화면에 평문으로 보이지 않는다(그 PC 에서 고칠 수도 없다).
  // 사용자가 넣은 자기 아이디는 고칠 수 있게 그대로 둔다
  if (s.law?.oc?.trim() && s.policy?.locked.includes('law.oc')) s.law.oc = '****';
  return s;
}

const isMasked = (v: unknown) => typeof v === 'string' && v.includes('****');

/** 마스킹된 키가 되돌아오면 버림 (재귀) */
function dropMaskedSecrets(obj: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_FIELDS.includes(k) && isMasked(v)) delete obj[k];
    else if (v && typeof v === 'object' && !Array.isArray(v)) dropMaskedSecrets(v as Record<string, unknown>);
  }
}

/** 저장 줄: 앞 저장이 끝난 뒤의 사용자 값에서 출발한다
 *  (동시에 부르면 같은 옛 값에서 출발해 한쪽이 사라지고, Windows 는 같은 파일 바꿔 넣기가 EPERM) */
let saving: Promise<unknown> = Promise.resolve();

/** 누가 저장하나. byUser: 화면의 설정 저장(update_settings RPC), dismissBroken: 화면에서 깨진 설정 파일 안내를 닫음.
 *  둘 다 없으면 내부 저장(지출조서 서식 학습 등) */
export interface SaveBy { byUser?: boolean; dismissBroken?: boolean }

/** 고정 경로는 버리고 실제 적용된 설정을 돌려준다. settings.json 에는 사용자 값만 쓴다. 여러 번 불러도 차례로 저장한다 */
export function updateSettings(patch: Record<string, unknown>, by: SaveBy = {}): Promise<Settings> {
  const run = saving.then(() => applyUpdate(patch, by));
  saving = run.catch(() => undefined);
  return run;
}

async function applyUpdate(patch: Record<string, unknown>, by: SaveBy): Promise<Settings> {
  // 설정 파일을 읽지 못해(다른 프로그램이 쥠) 기본값으로 열려 있는 채로 저장하면 파일의 AI 키·기관 정보·결재선이 통째로 덮인다
  // → 다시 읽어 보고, 그래도 못 읽으면 저장하지 않는다
  if (loadedAt === -1) {
    reload();
    if (loadedAt === -1) {
      throw new Error(unreadMark
        ? `설정 파일을 읽을 수 없어 저장하지 않았습니다(덮어쓰면 그 안의 기관 정보·AI 연결을 잃습니다). 파일(${unreadMark.file})의 권한에서 이 계정에 읽기·쓰기를 허용한 뒤 앱을 다시 켜세요.`
        : '설정 파일을 지금 읽을 수 없어 저장하지 않았습니다. 잠시 뒤 다시 저장하세요. 계속되면 앱을 끝냈다 다시 켜세요.');
    }
  }
  const shown = getSettings() as unknown as Obj;
  const sanitized: Record<string, unknown> = {};
  for (const key of Object.keys(patch)) {
    if (FORBIDDEN_KEYS.has(key) || !ALLOWED_SECTIONS.has(key)) continue;
    sanitized[key] = patch[key];
  }
  dropMaskedSecrets(sanitized);
  dropAdminOnly(sanitized);
  // 화면·RPC 가 보낸 값도 같은 모양 검사 ({ ai: { openai: null } } 을 저장하면 다음 읽기부터 설정 화면이 안 열렸다)
  // 상한을 넘은 값은 말없이 버리지 않고 저장을 막는다(버리면 성공 응답인데 그 칸이 비거나 앞 값으로 남았다)
  const tooBig: string[] = [];
  const clean = dropBadShapes(sanitized, DEFAULT_SETTINGS as unknown as Obj, '', tooBig);
  if (tooBig.length) throw new Error(`설정을 저장하지 않았습니다. ${tooBig.slice(0, 3).join(' ')}${tooBig.length > 3 ? ` 외 ${tooBig.length - 3}건.` : ''}`);
  for (const k of Object.keys(sanitized)) if (k in clean) sanitized[k] = clean[k]; else delete sanitized[k];
  // AI 서버 주소를 바꾸면서 키는 새로 넣지 않았으면(가린 키가 돌아와 버려짐, 빈 칸) 옛 키를 지운다: 남기면 옛 키가 새 주소로 나갔다.
  // 이번 실행에 암호 키가 없어 못 푼 옛 키(빈 칸으로 보임)도: 파일의 암호문이 남아 다음 실행에 새 주소의 키로 살아났다(65차)
  const stale: Array<[string, string]> = [];
  const norm = (u: unknown) => String(u ?? '').trim().replace(/\/+$/, '');
  for (const slot of ['openai', 'local'] as const) {
    const p = isObj(sanitized.ai) && isObj(sanitized.ai[slot]) ? sanitized.ai[slot] as Obj : undefined;
    const old = (shown.ai as Obj)[slot] as Obj;
    if (!p || typeof p.base_url !== 'string' || p.api_key || norm(p.base_url) === norm(old.base_url)) continue;
    if (old.api_key) p.api_key = '';
    const sealed = unreadable.get(slot);
    if (sealed !== undefined) stale.push([slot, sealed]);
  }

  const next = structuredClone(user);
  applyPatch(next, sanitized, shown, new Set(policy?.lockedPaths), '');
  // 주소를 기관 기본 주소로 되돌렸으면 떠날 때 비운 키(빈 칸)와 그 주소를 사용자 값에서 지워 기관 기본 키가 다시 쓰이게 한다(66차:
  // 빈 키가 기관 키를 계속 가려 키를 요구하는 기관 서버에 인증이 실패했다. 같은 주소에서 키 지우기를 누른 것은 그대로 둔다)
  for (const slot of ['openai', 'local'] as const) {
    const p = isObj(sanitized.ai) && isObj(sanitized.ai[slot]) ? sanitized.ai[slot] as Obj : undefined;
    const orgUrl = policy?.defaults ? aiSection(policy.defaults, slot)?.base_url : undefined;
    const mine = aiSection(next, slot);
    if (!p || !mine || typeof p.base_url !== 'string' || typeof orgUrl !== 'string' || mine.api_key !== '') continue;
    if (norm(p.base_url) !== norm(orgUrl) || norm(p.base_url) === norm(((shown.ai as Obj)[slot] as Obj).base_url)) continue;
    delete mine.api_key;
    if (typeof mine.base_url === 'string' && norm(mine.base_url) === norm(orgUrl)) delete mine.base_url;
  }
  // 깨진 설정 파일 표지는 사용자가 값을 넣어 저장했거나 안내를 닫았을 때만 지운다. 내부 저장(학습·키 암호화)과
  // 화면이 다시 읽으려고 보내는 빈 저장({})은 남긴다: 지출조서 서식 학습 한 번에 사용자가 안내를 보기 전에 꺼졌다
  const seen = by.dismissBroken || (by.byUser && Object.keys(sanitized).length > 0);
  if (seen) delete next.broken;
  for (const [slot] of stale) unreadable.delete(slot);
  try { await persist(next); } catch (err) {
    for (const [slot, sealed] of stale) unreadable.set(slot, sealed);
    throw err;
  }

  user = next;
  if (seen) brokenMark = null;
  logger.info('[config] updated');
  return compose();
}

/** settings.json 쓰기 — 임시 파일 뒤 바꿔 넣기, 키는 암호화(sealedForFile) */
async function persist(next: Obj): Promise<void> {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  const p = configPath();
  // 동시에 두 번 저장해도 같은 임시 파일을 두고 다투지 않게
  const tmp = `${p}.${process.pid}.${++tmpSeq}.tmp`;
  try {
    const text = JSON.stringify({ version: 2, ...sealedForFile(next) }, null, 2);
    // 임시 파일이 디스크에 다 내려간 뒤에 바꿔 넣는다: 안 그러면 쓰는 중 전원이 나갔을 때 이름만 바뀐 빈 settings.json 이 남아
    // 다음 실행이 깨진 파일로 치우고 설정이 통째로 기본값이 된다
    const fh = await open(tmp, 'w', 0o600);
    try {
      await fh.writeFile(text, 'utf-8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    await renameRetry(tmp, p);
  } catch (err) {
    // 다 쓰지 못한 임시 파일은 지운다 (남으면 앱 데이터 폴더에 settings.json.<pid>.<n>.tmp 가 쌓였다)
    await rm(tmp, { force: true }).catch(() => undefined);
    const e = err as NodeJS.ErrnoException;
    // 문서 저장 오류 안내("설정 > 저장 위치를 바꾸세요")는 여기와 맞지 않는다
    if (/^(EACCES|EPERM|EROFS)$/.test(e.code ?? '')) {
      throw new Error(`설정 파일을 저장할 권한이 없습니다. 앱 데이터 폴더(${dir})에 쓸 수 있는지 확인하거나 IT 담당자에게 문의하세요.`);
    }
    if (e.code === 'ENOSPC' || e.code === 'EDQUOT') {
      throw new Error(`디스크 공간이 부족해 설정을 저장하지 못했습니다. 앱 데이터 폴더(${dir})가 있는 디스크의 공간을 비운 뒤 다시 저장하세요.`);
    }
    // 그 밖의 오류도 안내에 내부 임시 이름이 아니라 settings.json 이 보이게
    if (e.path === tmp) e.path = p;
    if (typeof e.message === 'string') e.message = e.message.split(tmp).join(p);
    throw err;
  }
  // 바꿔 넣은 폴더 항목도 디스크에 (Windows 는 폴더를 열어 sync 할 수 없어 건너뛴다)
  if (process.platform !== 'win32') {
    try {
      const d = await open(dir, 'r');
      try { await d.sync(); } finally { await d.close(); }
    } catch { /* 못 해도 저장은 됐다 */ }
  }
  try { chmodSync(p, 0o600); } catch { /* Windows 는 무시 */ }
  // 내가 쓴 것은 "다른 프로세스가 바꿈"이 아니다
  loadedAt = fileStamp();
}

/** 사용자 값에 patch 를 얹는다. 고정 경로는 버리고(정책을 빼면 원래 값이 돌아오게),
 *  사용자가 정한 적 없는 값을 보이는 그대로 돌려보낸 것도 굳히지 않는다(화면은 구획째 보낸다 — 기관 기본값이 바뀌면 따라가게) */
function applyPatch(target: Obj, patch: Obj, shown: Obj | undefined, locked: Set<string>, prefix: string): void {
  for (const [k, v] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    const path = prefix + k;
    if (locked.has(path)) { logger.info(`[config] ${path} 는 기관 배포 설정으로 고정돼 바꾸지 않습니다`); continue; }
    const own = Object.hasOwn(target, k);
    const cur = shown && Object.hasOwn(shown, k) ? shown[k] : undefined;
    if (isObj(v) && (!own || isObj(target[k]))) {
      const sub = own ? target[k] as Obj : {};
      applyPatch(sub, v, isObj(cur) ? cur : undefined, locked, `${path}.`);
      if (!own && Object.keys(sub).length) target[k] = sub;
    } else if (own || JSON.stringify(v) !== JSON.stringify(cur)) {
      target[k] = v;
    }
  }
}

function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  for (const key of Object.keys(source)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const sv = source[key];
    const tv = target[key];
    if (sv && typeof sv === 'object' && !Array.isArray(sv) && tv && typeof tv === 'object' && !Array.isArray(tv)) {
      target[key] = deepMerge(tv as Record<string, unknown>, sv as Record<string, unknown>);
    } else if (sv !== undefined) {
      target[key] = sv;
    }
  }
  return target;
}

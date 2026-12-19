/** MCP 원클릭 — PC 의 AI 에이전트에 KorDoc AI MCP 서버('kordoc-ai') 등록
 *
 * npx 없이 동봉 Node(process.execPath) + 이 엔진 번들 + --mcp 로 등록한다 (폐쇄망 PC 에서도 동작).
 * 도구는 앱의 'AI에게 일 시키기'와 같은 목록(core/agent-tools). 예전 판이 등록한 'kordoc'(앱에 든 kordoc/dist/mcp.js)은 지운다.
 * 폐쇄망 모드면 KORDOC_OFFLINE=1, root_dir 을 주면 KORDOC_ROOT(그 폴더 밖 파일 차단), 앱이 받아 둔 OCR 모델을 같이 쓰게 KORDOC_MODEL_CACHE.
 * 설정 파일에 주석(JSONC)이 있으면 주석을 뺀 채 다시 쓰므로 원본을 `.kordoc-backup` 으로 남긴다.
 * 읽을 수 없는 설정 파일은 덮어쓰지 않는다 (사용자 설정 보호). Codex 는 TOML 이라 우리 서버 표만 바꿔 쓴다.
 */

import { existsSync, readdirSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpEnv } from '../../types/rpc-contract.js';
import { getSettings } from '../../infra/config.js';
import { mcpBlocked } from '../../infra/net-guard.js';
import { logger } from '../../infra/logger.js';
import { renameRetry } from '../../infra/rename.js';
import { kordocMcpPath } from '../kordoc-cli.js';
import { modelCacheDir } from '../system/index.js';

type Key = 'mcpServers' | 'servers' | 'context_servers' | 'toml';
/** probeOnly: 설정 파일의 위 폴더가 늘 있어(홈) 설치 여부를 probes 로만 본다 */
interface ClientDef { id: string; name: string; configPath: string; key: Key; probes: string[]; probeOnly?: boolean }

export const SERVER_NAME = 'kordoc-ai';

/** MCP 로 띄울 엔진 진입 파일 — 설치본은 이 번들 자신(dist/bundle.mjs). 소스·tsc 출력에서 개발할 땐 레포의 dist/bundle.mjs */
export function engineEntryPath(): string {
  const self = fileURLToPath(import.meta.url);
  return /bundle\.mjs$/.test(self) ? self : resolve(dirname(self), '..', '..', '..', 'dist', 'bundle.mjs');
}

/** Windows Claude Desktop 설정 자리: 스토어(MSIX)판은 %LOCALAPPDATA%\\Claude-Data\\claude_<id>\\ 에 둔다 (예전 %APPDATA%\\Claude 에는 옮겼다는 표시만 남는다).
 *  거기에 쓰지 않으면 "연결됨"으로만 보이고 Claude Desktop 은 도구를 읽지 않았다 */
function claudeDesktopConfig(appData: string, local: string): string {
  const name = 'claude_desktop_config.json';
  const first = (dir: string, re: RegExp) => { try { return readdirSync(dir).find((d) => re.test(d)); } catch { return undefined; } };
  const data = first(join(local, 'Claude-Data'), /^claude_/i);
  if (data) return join(local, 'Claude-Data', data, name);
  const pkg = first(join(local, 'Packages'), /^Claude_/i);
  if (pkg && existsSync(join(local, 'Packages', pkg, 'LocalCache', 'Roaming', 'Claude'))) return join(local, 'Packages', pkg, 'LocalCache', 'Roaming', 'Claude', name);
  return join(appData, 'Claude', name);
}

function clientDefs(): ClientDef[] {
  const home = homedir();
  const win = process.platform === 'win32';
  const mac = process.platform === 'darwin';
  const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const userCfg = win ? appData : mac ? join(home, 'Library', 'Application Support') : join(home, '.config');
  // Codex 는 CODEX_HOME 이 있으면 그 폴더의 config.toml 을 읽는다 (구독 실행도 이 변수를 따른다)
  const codexHome = process.env.CODEX_HOME?.trim() || join(home, '.codex');
  return [
    { id: 'claude-code', name: 'Claude Code', key: 'mcpServers', configPath: join(home, '.claude.json'), probes: [join(home, '.claude')], probeOnly: true },
    { id: 'codex', name: 'Codex', key: 'toml', configPath: join(codexHome, 'config.toml'), probes: [codexHome] },
    { id: 'claude-desktop', name: 'Claude Desktop', key: 'mcpServers', configPath: win ? claudeDesktopConfig(appData, local) : join(userCfg, 'Claude', 'claude_desktop_config.json'),
      probes: win ? [join(local, 'AnthropicClaude'), join(local, 'Programs', 'claude-desktop'), join(local, 'Claude-Data')] : mac ? ['/Applications/Claude.app'] : [] },
    { id: 'cursor', name: 'Cursor', key: 'mcpServers', configPath: join(home, '.cursor', 'mcp.json'),
      probes: win ? [join(local, 'Programs', 'cursor')] : mac ? ['/Applications/Cursor.app'] : [] },
    { id: 'vscode', name: 'VS Code', key: 'servers', configPath: join(userCfg, 'Code', 'User', 'mcp.json'),
      probes: win ? [join(local, 'Programs', 'Microsoft VS Code')] : mac ? ['/Applications/Visual Studio Code.app'] : [] },
    { id: 'windsurf', name: 'Windsurf', key: 'mcpServers', configPath: join(home, '.codeium', 'windsurf', 'mcp_config.json'),
      probes: win ? [join(local, 'Programs', 'windsurf')] : mac ? ['/Applications/Windsurf.app'] : [] },
    { id: 'gemini-cli', name: 'Gemini CLI', key: 'mcpServers', configPath: join(home, '.gemini', 'settings.json'), probes: [] },
    // Zed 설정 자리 (Zed 문서): macOS·Linux ~/.config/zed, Windows %APPDATA%Zed. ~/.zed 에 쓰면 Zed 가 읽지 않아 연결했다고만 나왔다
    { id: 'zed', name: 'Zed', key: 'context_servers', configPath: win ? join(appData, 'Zed', 'settings.json') : join(home, '.config', 'zed', 'settings.json'),
      probes: mac ? ['/Applications/Zed.app'] : [] },
  ];
}

/** 문자열 밖의 끝 쉼표(",}"·",]")만 뺀다: 글 전체에 바꾸기를 걸면 값 "short, }" 의 쉼표까지 지웠다 */
function dropTrailingCommas(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === ',' && /^\s*[}\]]/.test(text.slice(i + 1))) continue;
    else out += ch;
  }
  return out;
}

/** 주석·끝 쉼표를 뺀 JSON (문자열 안은 건드리지 않음) */
function stripJsonc(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += ch;
  }
  return dropTrailingCommas(out);
}

/** 설정 파일 읽기 — 없으면 {}, JSONC 면 hadComments, 아예 못 읽으면 오류 */
async function readConfig(path: string): Promise<{ data: Record<string, unknown>; hadComments: boolean }> {
  if (!existsSync(path)) return { data: {}, hadComments: false };
  const raw = (await readFile(path, 'utf-8')).replace(/^﻿/, '');
  if (!raw.trim()) return { data: {}, hadComments: false };
  try {
    return { data: JSON.parse(raw) as Record<string, unknown>, hadComments: false };
  } catch {
    try {
      return { data: JSON.parse(stripJsonc(raw)) as Record<string, unknown>, hadComments: true };
    } catch {
      throw new Error(`설정 파일을 읽을 수 없어 건드리지 않았습니다. 직접 확인하세요: ${path}`);
    }
  }
}

const serverArgs = (): string[] => [engineEntryPath(), '--mcp'];

function serverEntry(key: Key, env: Record<string, string>): Record<string, unknown> {
  const command = process.execPath;
  const args = serverArgs();
  const withEnv = Object.keys(env).length ? { env } : {};
  if (key === 'servers') return { type: 'stdio', command, args, ...withEnv };
  if (key === 'context_servers') return { command: { path: command, args, ...withEnv } };
  return { command, args, ...withEnv };
}

/** 예전 판 앱이 등록한 kordoc 항목 (앱에 든 kordoc/dist/mcp.js) — 사용자가 따로 등록한 kordoc(npx 등)은 둔다 */
function isOldAppEntry(v: unknown): boolean {
  const e = v as { args?: unknown; command?: { args?: unknown } } | undefined;
  const args = Array.isArray(e?.args) ? e.args : Array.isArray(e?.command?.args) ? e.command.args : [];
  // 설치 자리가 바뀐 앱(NSIS → MSI, 개발 빌드)의 kordoc 도 앱 것: 경로 끝이 kordoc/dist/mcp.js 면 뺀다
  return typeof args[0] === 'string' && (resolve(args[0]) === resolve(kordocMcpPath()) || (/[\\/]node_modules[\\/]kordoc[\\/]dist[\\/]mcp\.js$/i.test(args[0]) && /[\\/](?:KorDoc AI|kordoc-ai)[\\/]/i.test(args[0])));
}

/** TOML 표 머리 [a.b]·[[a.b]] — 값 줄의 배열("[1, 2],")·여러 줄 배열 조각과 가르려고 ] 뒤에는 주석만 허용 */
const TOML_HEADER = /^\s*\[\[?\s*([^[\]=]+?)\s*\]\]?\s*(#.*)?$/;
const TOML_KEY = /^\s*([A-Za-z0-9_\-.'" ]+?)\s*=/;
const tomlParts = (k: string) => k.split('.').map((s) => s.trim().replace(/^(["'])(.*)\1$/, '$2'));
const isOurs = (parts: string[]) => parts[0] === 'mcp_servers' && parts[1] === SERVER_NAME;

/** Codex config.toml 에서 우리 서버를 뺀 줄들 — [mcp_servers.kordoc-ai] 표(하위 표 포함, 머리 뒤 주석·따옴표 키),
 *  [mcp_servers] 안의 kordoc-ai = { … } 인라인 표·점 키, 맨 위의 mcp_servers.kordoc-ai.… 점 키 */
function stripTomlServer(text: string): { kept: string[]; found: boolean } {
  const kept: string[] = [];
  let table: string[] = [];
  let skipping = false;
  let found = false;
  /** 우리 표에서 뺀 줄 가운데 끝의 주석·빈 줄: 다음 표의 머리 주석이라 다음 표가 나오면 되살린다 (지우면 "# 사내 서버" 같은 설명이 사라졌다) */
  let tail: string[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const head = TOML_HEADER.exec(line);
    if (head) {
      if (skipping) kept.push(...tail);
      tail = [];
      table = tomlParts(head[1]);
      skipping = isOurs(table);
      found ||= skipping;
      if (!skipping) kept.push(line);
      continue;
    }
    if (skipping) {
      if (/^\s*(#.*)?$/.test(line)) tail.push(line);
      else tail = [];
      continue;
    }
    const key = TOML_KEY.exec(line);
    // 점 키의 여러 줄 배열(args = [ … ])은 끝 줄까지 뺀다: 첫 줄만 빼면 남은 조각 때문에 Codex 가 설정 전체를 못 읽었다
    if (key && isOurs([...table, ...tomlParts(key[1])])) { found = true; i = valueEnd(lines, i); continue; }
    kept.push(line);
  }
  return { kept, found };
}

/** 우리가 넣는 env 열쇠: 다시 연결하면 지금 값으로 바꾸고(빠진 것은 지움), 사용자가 더한 다른 열쇠는 둔다 */
const OUR_ENV = new Set(['KORDOC_MODEL_CACHE', 'ProgramData', 'KORDOC_AI_POLICY', 'KORDOC_OFFLINE', 'KORDOC_ROOT']);

/** 따옴표 밖의 [ { 수 − ] } 수 (줄 끝 주석 앞까지) */
function bracketDelta(line: string): number {
  let d = 0;
  let q = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '#') break;
    else if (c === '[' || c === '{') d++;
    else if (c === ']' || c === '}') d--;
  }
  return d;
}

/** at 줄에서 시작한 값의 끝 줄 (여러 줄 배열 args = [ … ] 을 반만 지우면 TOML 이 깨진다) */
function valueEnd(lines: string[], at: number): number {
  let depth = 0;
  for (let i = at; i < lines.length; i++) {
    depth += bracketDelta(i === at ? lines[i].slice(lines[i].indexOf('=') + 1) : lines[i]);
    if (depth <= 0) return i;
  }
  return at;
}

/** 한 줄 표·쉼표로 이은 "k = v" 들을 맨 위 쉼표로 나눈다 (따옴표·괄호 안의 쉼표는 건너뛴다) */
function tomlItems(text: string): string[] {
  const t = text.trim();
  const body = t.startsWith('{') ? t.slice(1, t.lastIndexOf('}') < 0 ? undefined : t.lastIndexOf('}')) : t;
  const out: string[] = [];
  let cur = '';
  let q = '';
  let d = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (q) { cur += c; if (c === '\\' && q === '"') cur += body[++i] ?? ''; else if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '{' || c === '[') d++;
    else if (c === '}' || c === ']') d--;
    else if (c === ',' && d === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** "A = \"1\", 'B' = 'x'" 꼴의 열쇠·값 (기본·리터럴 문자열). 못 읽는 쌍은 raw 에 글 그대로 둔다: 말없이 빼면 다시 연결할 때
 *  사용자 env 가 사라졌다 ("hi \\U0001F600" 같은 TOML 이스케이프·작은따옴표 열쇠) */
function tomlPairs(text: string): { pairs: Array<[string, string]>; raw: string[] } {
  const pairs: Array<[string, string]> = [];
  const raw: string[] = [];
  for (const item of tomlItems(text)) {
    const m = /^([A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')$/.exec(item);
    try {
      if (!m) throw new Error('못 읽는 쌍');
      const key = m[1].startsWith('"') ? JSON.parse(m[1]) as string : m[1].replace(/^'(.*)'$/, '$1');
      const value = m[2].startsWith("'") ? m[2].slice(1, -1) : JSON.parse(m[2].replace(/\\U([0-9A-Fa-f]{8})/g, (_s, h: string) => String.fromCodePoint(parseInt(h, 16)))) as string;
      pairs.push([key, value]);
    } catch { raw.push(item); }
  }
  return { pairs, raw };
}

/** 줄 어디에 있든 "A = \"1\"" 꼴의 열쇠·값을 모두 찾는다 (등록을 읽어 폴더 제한 KORDOC_ROOT 를 볼 때: 표·점 키·한 줄 표 어느 꼴이든) */
function looseTomlPairs(text: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const m of text.matchAll(/([A-Za-z0-9_-]+|"[^"]*")\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/g)) {
    try { out.push([m[1].replace(/^"(.*)"$/, '$1'), m[2].startsWith("'") ? m[2].slice(1, -1) : JSON.parse(m[2]) as string]); } catch { /* 못 읽는 값 */ }
  }
  return out;
}

/** TOML 열쇠: 맨 글자·숫자·_·- 가 아니면 따옴표로 ("ProgramFiles(x86)" 을 따옴표 없이 써서 Codex 가 설정 파일을 못 읽었다) */
const tomlKey = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));
const tomlEnvLine = (env: Record<string, string>, raw: string[] = []) => `env = { ${[...Object.entries(env).map(([k, v]) => `${tomlKey(k)} = ${JSON.stringify(v)}`), ...raw].join(', ')} }`;

/** 표 밖에 적힌 우리 서버 정의([mcp_servers] 안의 kordoc-ai = { … } 한 줄 표, mcp_servers.kordoc-ai.X 점 키)에서 옮길 것:
 *  command·args 밖의 설정 줄과 env (우리 열쇠는 뺀다) */
function carriedSettings(lines: string[]): { lines: string[]; env: Record<string, string>; raw: string[] } {
  const out = { lines: [] as string[], env: {} as Record<string, string>, raw: [] as string[] };
  const takeEnv = (text: string) => {
    const { pairs, raw } = tomlPairs(text);
    for (const [k, v] of pairs) if (!OUR_ENV.has(k)) out.env[k] = v;
    out.raw.push(...raw);
  };
  let table: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const h = TOML_HEADER.exec(lines[i]);
    if (h) { table = tomlParts(h[1]); continue; }
    const k = TOML_KEY.exec(lines[i]);
    if (!k || isOurs(table)) continue;
    const full = [...table, ...tomlParts(k[1])];
    if (!isOurs(full)) continue;
    const end = valueEnd(lines, i);
    const value = lines.slice(i, end + 1).join('\n').slice(lines[i].indexOf('=') + 1).trim();
    const rest = full.slice(2);
    if (!rest.length) {
      for (const item of tomlItems(value)) {
        const name = tomlParts(item.slice(0, item.indexOf('=')).trim())[0];
        if (name === 'env') takeEnv(item.slice(item.indexOf('=') + 1));
        else if (name && name !== 'command' && name !== 'args') out.lines.push(item);
      }
    } else if (rest[0] === 'env') takeEnv(rest.length === 1 ? value : `${tomlKey(rest[1])} = ${value}`);
    else if (rest[0] !== 'command' && rest[0] !== 'args') out.lines.push(`${rest.join('.')} = ${value}`);
    i = end;
  }
  return out;
}

/** Codex config.toml 에 우리 서버를 쓴다. JSON 문자열은 TOML 기본 문자열과 같은 꼴이라 그대로 쓴다.
 *  [mcp_servers.kordoc-ai] 표가 있으면 그 자리에서 command·args·env 만 바꾼다: 표를 통째로 빼고 끝에 새로 붙이면 사용자가 넣은
 *  tool_timeout_sec·startup_timeout_sec 와 다음 표의 머리 주석이 사라졌다. env 는 우리 열쇠만 바꾸고 사용자 열쇠는 둔다
 *  ([mcp_servers.kordoc-ai.env] 하위 표로 적었으면 그 표에). 맨 위의 mcp_servers = { … } 한 줄 표는 고치면 표를 두 번 적게 되어
 *  Codex 가 설정을 못 읽는다 → 건드리지 않고 할 일을 알린다 */
export function withTomlServer(text: string, env: Record<string, string>): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const heads: Array<{ i: number; parts: string[] }> = [];
  lines.forEach((l, i) => { const h = TOML_HEADER.exec(l); if (h) heads.push({ i, parts: tomlParts(h[1]) }); });
  const rootEnd = heads[0]?.i ?? lines.length;
  if (lines.slice(0, rootEnd).some((l) => { const k = TOML_KEY.exec(l); return !!k && tomlParts(k[1]).join('.') === 'mcp_servers'; })) {
    throw new Error('Codex 설정(config.toml)에 mcp_servers 가 한 줄 표(mcp_servers = { … } 꼴)로 적혀 있어 고치지 않았습니다. 그 줄을 [mcp_servers.서버이름] 꼴의 표로 나눠 적은 뒤 다시 연결하세요.');
  }
  const q = (s: string) => JSON.stringify(s);
  const fresh = [`command = ${q(process.execPath)}`, `args = [${serverArgs().map(q).join(', ')}]`];
  const main = heads.find((h) => isOurs(h.parts) && h.parts.length === 2 && !/^\s*\[\[/.test(lines[h.i]));
  if (!main) {
    // 표 밖에 적힌 우리 서버([mcp_servers] 안의 kordoc-ai = { … }·점 키)의 command·args 밖 설정과 사용자 env 는 새 표로 옮긴다
    // (통째로 새로 써서 startup_timeout_sec·HTTPS_PROXY 가 사라졌다)
    const carry = carriedSettings(lines);
    const keep = stripTomlServer(text).kept;
    while (keep.length && !keep[keep.length - 1].trim()) keep.pop();
    const allEnv = { ...carry.env, ...env };
    const block = [`[mcp_servers.${SERVER_NAME}]`, ...fresh, ...carry.lines, ...(Object.keys(allEnv).length || carry.raw.length ? [tomlEnvLine(allEnv, carry.raw)] : [])];
    return `${keep.length ? `${keep.join('\n')}\n\n` : ''}${block.join('\n')}\n`;
  }
  const endOf = (i: number) => heads.find((h) => h.i > i)?.i ?? lines.length;
  const envHead = heads.find((h) => isOurs(h.parts) && h.parts.length === 3 && h.parts[2] === 'env');
  const drop = new Set<number>();
  const userEnv: Record<string, string> = {};
  const userRaw: string[] = [];
  // 표 밖에 따로 적힌 우리 서버(맨 위 mcp_servers.kordoc-ai.… 점 키, [mcp_servers] 안의 kordoc-ai = { … })는 뺀다: 표와 함께 있으면 두 번 적은 것이다
  for (let i = 0, table: string[] = []; i < lines.length; i++) {
    const h = TOML_HEADER.exec(lines[i]);
    if (h) { table = tomlParts(h[1]); continue; }
    const k = isOurs(table) ? null : TOML_KEY.exec(lines[i]);
    if (!k || !isOurs([...table, ...tomlParts(k[1])])) continue;
    const end = valueEnd(lines, i);
    for (let j = i; j <= end; j++) drop.add(j);
    i = end;
  }
  for (let i = main.i + 1; i < endOf(main.i); i++) {
    const k = TOML_KEY.exec(lines[i]);
    const key = k ? tomlParts(k[1]) : [];
    if (!['command', 'args', 'env'].includes(key[0])) continue;
    const end = valueEnd(lines, i);
    if (key[0] === 'env') {
      const value = lines.slice(i, end + 1).join('\n').slice(lines[i].indexOf('=') + 1);
      const { pairs, raw } = key.length === 1 ? tomlPairs(value) : tomlPairs(`${key[1]} = ${value.trim()}`);
      for (const [ek, ev] of pairs) if (!OUR_ENV.has(ek)) userEnv[ek] = ev;
      userRaw.push(...raw);
    }
    for (let j = i; j <= end; j++) drop.add(j);
    i = end;
  }
  if (envHead) {
    for (let i = envHead.i + 1; i < endOf(envHead.i); i++) {
      const k = TOML_KEY.exec(lines[i]);
      if (k && OUR_ENV.has(tomlParts(k[1])[0])) drop.add(i);
    }
  }
  const merged = { ...userEnv, ...env };
  const out: string[] = [];
  lines.forEach((l, i) => {
    if (drop.has(i)) return;
    out.push(l);
    if (i === main.i) out.push(...fresh, ...(!envHead && (Object.keys(merged).length || userRaw.length) ? [tomlEnvLine(merged, userRaw)] : []));
    if (i === envHead?.i) out.push(...Object.entries(env).map(([k, v]) => `${tomlKey(k)} = ${q(v)}`));
  });
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

/** 바꿔 쓰기 전 백업: 처음 원본(.kordoc-backup)은 한 번만, 그 뒤로는 바꾸기 직전 판(.kordoc-backup-last)을 남긴다.
 *  원본만 남기면 두 번째 연결이 그사이 사용자가 적은 주석·설정을 어디에도 남기지 않고 지웠다 */
async function backupBefore(path: string): Promise<void> {
  if (!existsSync(path)) return;
  const bak = `${path}.kordoc-backup`;
  await copyFile(path, existsSync(bak) ? `${path}.kordoc-backup-last` : bak);
}

/** 설정 파일을 통째로 바꿔 쓴다 (옆에 다 쓴 뒤 바꿔치기). 다른 프로그램(Claude·Codex 등)의 설정이라,
 *  쓰는 도중에 꺼지거나 디스크가 차면 반쯤 쓴 파일이 남아 그 프로그램의 설정이 통째로 날아간다 */
async function writeWhole(link: string, text: string): Promise<void> {
  // 설정 파일이 심볼릭 링크(dotfiles 저장소)면 링크 대상에 쓴다: 링크 자리에 바꿔 넣으면 링크가 일반 파일로 바뀌어 저장소 쪽과 갈라졌다
  const path = await realpath(link).catch(() => link);
  const tmp = `${path}.kordoc-tmp`;
  // 원래 권한을 그대로 — 다른 MCP 서버의 토큰을 흔히 담은 0600 파일(~/.claude.json 등)이 기본 0644 임시 파일로 바꿔치기돼 다른 계정이 읽게 됐다
  const mode = await stat(path).then((st) => st.mode & 0o777, () => 0o600);
  try {
    await writeFile(tmp, text, { encoding: 'utf-8', mode });
    await chmod(tmp, mode);
    await renameRetry(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** 따옴표 밖의 줄 끝 주석을 뗀다 */
const dropComment = (line: string) => line.replace(/^((?:"(?:[^"\\]|\\.)*"|'[^']*'|[^"'#])*)#.*$/, '$1');

/** TOML 글 하나 또는 글 목록(여러 줄·끝 쉼표도). 기본·리터럴 문자열만, 못 읽으면 undefined */
function tomlValue(text: string): string | string[] | undefined {
  if (/"""|'''/.test(text)) return undefined;
  try {
    const all = (text.match(/"(?:[^"\\]|\\.)*"|'[^']*'/g) ?? []).map((s) => (s.startsWith("'") ? s.slice(1, -1) : JSON.parse(s) as string));
    return text.startsWith('[') ? all : all[0];
  } catch {
    return undefined;
  }
}

/** Codex 설정에 적힌 우리 서버의 command·args(못 읽으면 없음)와 폴더 제한. 표·env 하위 표·점 키·한 줄 표 어느 꼴이든, 여러 줄 값과 줄 끝 주석도 읽는다.
 *  우리가 쓴 꼴만 읽었더니, args 를 여러 줄로 나누거나 경로를 작은따옴표로 다듬은 설정에서 제한이 없는 것으로 보고 다시 연결할 때 말없이 풀었다(65차).
 *  rootUnread: 제한이 적혀 있는데 값을 못 읽었다 */
function tomlCommand(text: string): { command?: unknown; args?: unknown; root?: string; rootUnread?: boolean } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const got: Record<string, unknown> = {};
  const ours: string[] = [];
  let table: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const head = TOML_HEADER.exec(lines[i]);
    if (head) { table = tomlParts(head[1]); continue; }
    const k = TOML_KEY.exec(lines[i]);
    if (!k) continue;
    const key = [...table, ...tomlParts(k[1])];
    // 다른 칸의 값은 건너뛰지 않는다: 긴 글(""") 속의 "목록 = [" 을 여러 줄 배열로 보면 우리 표까지 지나쳐 제한을 놓친다
    if (!isOurs(key)) continue;
    const end = valueEnd(lines, i);
    const value = lines.slice(i, end + 1).map(dropComment).join('\n');
    i = end;
    ours.push(value);
    if (key.length === 3 && (key[2] === 'command' || key[2] === 'args')) got[key[2]] = tomlValue(value.slice(value.indexOf('=') + 1).trim());
  }
  const root = ours.flatMap(looseTomlPairs).filter(([k]) => k === 'KORDOC_ROOT').at(-1)?.[1];
  const empty = /KORDOC_ROOT\s*=\s*(?:""|'')\s*(?:[,}\n]|$)/;
  return { ...got, ...(root ? { root } : {}), ...(!root && ours.some((v) => v.includes('KORDOC_ROOT') && !empty.test(v)) ? { rootUnread: true } : {}) };
}

/** 등록이 지금 앱(동봉 Node + 엔진 입구)을 가리키는가 */
function pointsHere(command: unknown, args: unknown): boolean {
  const same = (a: unknown, b: string) => typeof a === 'string' && (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));
  return same(command, process.execPath) && Array.isArray(args) && same(args[0], engineEntryPath());
}

/** 등록 상태: 없음 · 지금 앱을 가리킴 · 다른 자리(지운 옛 설치·개발 빌드)를 가리킴. root: 그 등록의 폴더 제한(KORDOC_ROOT), rootUnread: 제한이 있는데 값을 못 읽음 */
async function registration(c: ClientDef): Promise<{ state: 'none' | 'ok' | 'stale'; root?: string; rootUnread?: boolean }> {
  if (!existsSync(c.configPath)) return { state: 'none' };
  if (c.key === 'toml') {
    // Codex 도 옛 설치를 가리키면 "다시 연결 필요" (표만 있으면 연결됨으로 보여 설치 자리가 바뀐 뒤 엔진을 못 띄웠다)
    const text = await readFile(c.configPath, 'utf-8');
    if (!stripTomlServer(text).found) return { state: 'none' };
    const { command, args, ...limit } = tomlCommand(text);
    // command·args 를 못 읽는 꼴이면 판정하지 않고 연결된 것으로 본다
    return { state: !command || !args || pointsHere(command, args) ? 'ok' : 'stale', ...limit };
  }
  const servers = (await readConfig(c.configPath)).data[c.key] as Record<string, unknown> | undefined;
  const e = servers && typeof servers === 'object' ? servers[SERVER_NAME] : undefined;
  if (!e) return { state: 'none' };
  const { command, args, env } = entryCommand(e);
  const root = typeof env?.KORDOC_ROOT === 'string' && env.KORDOC_ROOT ? env.KORDOC_ROOT : undefined;
  return { state: pointsHere(command, args) ? 'ok' : 'stale', ...(root ? { root } : {}) };
}

/** JSON 등록 항목의 command·args·env (Zed 는 command 안에 path·args·env) */
function entryCommand(e: unknown): { command: unknown; args: unknown; env?: Record<string, unknown> } {
  const o = (e && typeof e === 'object' ? e : {}) as { command?: unknown; args?: unknown; env?: unknown };
  const flat = typeof o.command === 'object' && o.command ? o.command as { path?: unknown; args?: unknown; env?: unknown } : undefined;
  const env = flat ? flat.env : o.env;
  return { command: flat ? flat.path : o.command, args: flat ? flat.args : o.args, ...(env && typeof env === 'object' ? { env: env as Record<string, unknown> } : {}) };
}

/** 이 설치를 가리키는 kordoc-ai 등록만 지운다. 제거 프로그램이 앱 파일을 지우기 전에 엔진을 --mcp-remove 로 띄워 부른다:
 *  남겨 두면 지운 node.exe 를 가리키는 등록 때문에 그 AI 프로그램을 켤 때마다 MCP 서버 오류가 떴다.
 *  다른 설치·개발 빌드를 가리키는 등록과 읽지 못하는 설정은 둔다. 지운 프로그램 이름 */
export async function removeMcpConfig(): Promise<string[]> {
  const removed: string[] = [];
  for (const c of clientDefs()) {
    try {
      if (!existsSync(c.configPath)) continue;
      if (c.key === 'toml') {
        const text = await readFile(c.configPath, 'utf-8');
        const cmd = tomlCommand(text);
        if (!pointsHere(cmd.command, cmd.args)) continue;
        await backupBefore(c.configPath);
        await writeWhole(c.configPath, `${stripTomlServer(text).kept.join('\n').replace(/\n+$/, '')}\n`);
      } else {
        const { data } = await readConfig(c.configPath);
        const servers = data[c.key] && typeof data[c.key] === 'object' ? (data[c.key] as Record<string, unknown>) : undefined;
        if (!servers?.[SERVER_NAME]) continue;
        const { command, args } = entryCommand(servers[SERVER_NAME]);
        if (!pointsHere(command, args)) continue;
        delete servers[SERVER_NAME];
        await backupBefore(c.configPath);
        await writeWhole(c.configPath, `${JSON.stringify(data, null, 2)}\n`);
      }
      removed.push(c.name);
    } catch (err) {
      logger.warn(`[mcp-setup] ${c.name} 등록을 지우지 못했습니다: ${err instanceof Error ? err.message : err}`);
    }
  }
  return removed;
}

export async function detectMcpEnv(): Promise<McpEnv> {
  const clients = await Promise.all(clientDefs().map(async (c) => {
    const installed = c.probes.some((p) => existsSync(p)) || (!c.probeOnly && (existsSync(c.configPath) || existsSync(dirname(c.configPath))));
    const reg = await registration(c).catch(() => ({ state: 'none' as const, root: undefined })); // 못 읽는 설정은 등록 안 된 것으로
    // 지금 걸린 폴더 제한도 싣는다: 화면이 모르고 "제한 없음"으로 다시 연결해 제한이 말없이 풀렸다
    return { id: c.id, name: c.name, installed, configured: reg.state === 'ok', ...(reg.state === 'stale' ? { stale: true } : {}), ...(reg.root ? { root: reg.root } : {}), config_path: c.configPath };
  }));
  return { clients };
}

/** next 가 지금 제한 now 보다 넓은가: 제한 없음이거나 now 안이 아닌 폴더 */
function widens(now: string, next: string | undefined): boolean {
  if (!next) return true;
  const norm = (p: string) => { const r = resolve(p).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? r.toLowerCase() : r; };
  const a = norm(now);
  const b = norm(next);
  return b !== a && !b.startsWith(`${a}${sep}`);
}

/** allowWider 가 아니면 폴더 제한을 넓히는(풀거나 다른 폴더로 옮기는) 다시 연결은 하지 않고 wider 로 돌려준다: 화면이 사용자에게 물은 뒤 allowWider 로 다시 부른다 */
export async function installMcpConfig(ids: string[], rootDir?: string, opts: { allowWider?: boolean } = {}): Promise<{ installed: string[]; failed: Array<{ client: string; error: string }>; wider?: Array<{ client: string; root: string }> }> {
  const blocked = mcpBlocked();
  if (blocked) throw new Error(blocked);
  const env: Record<string, string> = { KORDOC_MODEL_CACHE: modelCacheDir() };
  // AI 프로그램은 자식에게 정해진 환경 변수만 넘긴다. 기관 정책 파일 자리(%ProgramData%)를 엔진이 찾을 수 있게 함께 적는다
  if (process.platform === 'win32' && process.env.ProgramData) env.ProgramData = process.env.ProgramData;
  // 환경 변수로 준 정책 자리도: 빠져서 앱에서 잠긴 가리기·폐쇄망 모드가 이 엔진에서만 풀렸다(65차)
  const policyFile = process.env.KORDOC_AI_POLICY?.trim();
  if (policyFile) env.KORDOC_AI_POLICY = resolve(policyFile);
  if (getSettings().privacy.offline) env.KORDOC_OFFLINE = '1';
  if (rootDir) env.KORDOC_ROOT = rootDir;
  if (!existsSync(engineEntryPath())) throw new Error('엔진 번들(dist/bundle.mjs)이 없어 등록할 수 없습니다. 개발 중이면 node scripts/build-sidecar.mjs 로 먼저 만드세요.');
  const defs = clientDefs();
  const installed: string[] = [];
  const failed: Array<{ client: string; error: string }> = [];
  const wider: Array<{ client: string; root: string }> = [];
  for (const id of ids) {
    const c = defs.find((d) => d.id === id);
    if (!c) {
      failed.push({ client: id, error: '모르는 프로그램입니다.' });
      continue;
    }
    try {
      const now = opts.allowWider ? undefined : await registration(c).catch(() => undefined);
      // 제한이 적혀 있는데 값을 못 읽었으면 넓히는 것인지 알 수 없으니 늘 묻는다 (root 는 화면 문장 "지금은 … 폴더 안의 문서만" 에 들어간다)
      if (now?.rootUnread || (now?.root && widens(now.root, rootDir))) {
        wider.push({ client: id, root: now.root ?? '설정 파일에 적힌' });
        continue;
      }
      await mkdir(dirname(c.configPath), { recursive: true });
      if (c.key === 'toml') {
        const old = existsSync(c.configPath) ? await readFile(c.configPath, 'utf-8') : '';
        if (old) await backupBefore(c.configPath);
        await writeWhole(c.configPath, withTomlServer(old, env));
      } else {
        const { data, hadComments } = await readConfig(c.configPath);
        const servers = data[c.key] && typeof data[c.key] === 'object' ? (data[c.key] as Record<string, unknown>) : {};
        if (isOldAppEntry(servers.kordoc)) delete servers.kordoc;
        servers[SERVER_NAME] = serverEntry(c.key, env);
        data[c.key] = servers;
        // JSON 도 통째로 다시 쓰니(~/.claude.json 등) 주석이 없어도 남긴다
        void hadComments;
        await backupBefore(c.configPath);
        await writeWhole(c.configPath, `${JSON.stringify(data, null, 2)}\n`);
      }
      logger.info(`[mcp-setup] ${c.name}: ${SERVER_NAME} MCP 등록 → ${c.configPath}`);
      installed.push(id);
    } catch (err) {
      failed.push({ client: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { installed, failed, ...(wider.length ? { wider } : {}) };
}

/** 기관 배포 안내 문서(docs/deploy-policy.md)가 엔진과 맞는지 (97차 k37)
 *
 * 기관 전산 담당자는 이 문서만 보고 정책 파일을 만든다. 문서의 항목표에 있는 경로가 엔진이 받는 경로와 다르면
 * 고정했다고 믿은 값이 버려진다. 그래서 문서의 표를 읽어 엔진에 그대로 먹여 본다:
 *  - 표에 적힌 경로는 모두 엔진이 받는다(버린 값 0)
 *  - 엔진이 받는 경로는 모두 표에 있다
 *  - 문서가 약속한 효과(폐쇄망·공급자·가리기·저장 위치·구독·키 고정)가 난다
 *
 * 실제 사용자 폴더는 건드리지 않는다: 앱 데이터는 KORDOC_AI_DATA_DIR, 정책은 KORDOC_AI_POLICY 로 임시 폴더.
 */

import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SETTINGS, getSettings, reload, updateSettings } from '../src/infra/config.js';
import { assertAllowed, mcpBlocked, OfflineBlockedError } from '../src/infra/net-guard.js';

const repo = join(__dirname, '..', '..');
// Windows 에서 내려받은 저장소는 줄 끝이 \r\n 이라 아래 정규식들이 문서의 절을 찾지 못했다
const doc = readFileSync(join(repo, 'docs', 'deploy-policy.md'), 'utf-8').replace(/\r\n/g, '\n');
const root = mkdtempSync(join(tmpdir(), 'kordoc-k37-policy-'));
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

let n = 0;
let data = '';
let policyPath = '';
beforeEach(() => {
  n += 1;
  data = join(root, `data-${n}`);
  policyPath = join(root, `policy-${n}.json`);
  process.env.KORDOC_AI_DATA_DIR = data;
  process.env.KORDOC_AI_POLICY = policyPath;
});
afterAll(() => {
  delete process.env.KORDOC_AI_POLICY;
  rmSync(root, { recursive: true, force: true });
});

const writePolicy = (p: unknown) => writeFileSync(policyPath, typeof p === 'string' ? p : JSON.stringify(p));
const writeUser = (u: unknown) => { mkdirSync(data, { recursive: true }); writeFileSync(join(data, 'settings.json'), JSON.stringify(u)); };
const at = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((cur, k) => (isObj(cur) ? cur[k] : undefined), o);
const nest = (path: string, value: unknown): Obj => path.split('.').reduceRight<unknown>((v, k) => ({ [k]: v }), value) as Obj;

/** 문서 「정할 수 있는 항목」 표의 경로들. 한 칸에 여럿이면 구획을 줄여 적은 이름(`dept`)은 앞 경로의 구획을 잇는다 */
function docPaths(): string[] {
  const from = doc.indexOf('## 정할 수 있는 항목');
  const table = doc.slice(from, doc.indexOf('\n## ', from + 5));
  const out: string[] = [];
  for (const line of table.split('\n')) {
    if (!line.startsWith('| `')) continue;
    let parent = '';
    for (const m of line.split('|')[1].matchAll(/`([^`]+)`/g)) {
      const path = m[1].includes('.') ? m[1] : `${parent}.${m[1]}`;
      parent = path.slice(0, path.lastIndexOf('.'));
      out.push(path);
    }
  }
  return out;
}

/** 엔진 기본 설정의 맨 끝 경로들 (자유 키 맵 impact.baselines 는 문서 표기 그대로) */
function enginePaths(o: Obj, prefix = ''): string[] {
  return Object.entries(o).flatMap(([k, v]) => {
    if (isObj(v)) return Object.keys(v).length ? enginePaths(v, `${prefix}${k}.`) : [`${prefix}${k}.<일 종류>`];
    return [`${prefix}${k}`];
  });
}

/** 그 경로에 넣어 볼 값: 기본값과 같은 타입, 기본값과 다른 값 */
function sample(path: string): unknown {
  if (path === 'ai.provider') return 'openai';
  if (path === 'ai.embedded.gpu') return 'off';
  if (path === 'convert.ocr') return 'off';
  if (path === 'general.log_level') return 'warn';
  if (path.startsWith('impact.baselines.')) return 7;
  const d = at(DEFAULT_SETTINGS, path);
  if (path === 'receipt.columns') return [{ header: '지출일자', field: 'date' }, { header: '금액', field: 'amount' }];
  if (Array.isArray(d)) return ['가', '나'];
  if (typeof d === 'boolean') return !d;
  if (typeof d === 'number') return d + 1;
  if (/(?:_dir|_path|seal_image)$/.test(path)) return join(root, 'p', path);
  return `k37-${path}`;
}
const real = (path: string) => path.replace('<일 종류>', 'convert');

describe('문서의 항목표와 엔진이 받는 항목', () => {
  it('문서 표에 적힌 경로는 defaults·locked 어느 쪽에 적어도 엔진이 받는다', () => {
    const paths = docPaths();
    expect(paths.length).toBeGreaterThan(40);
    for (const set of ['defaults', 'locked'] as const) {
      const body: Obj = {};
      const merge = (a: Obj, b: Obj): Obj => { for (const [k, v] of Object.entries(b)) a[k] = isObj(v) && isObj(a[k]) ? merge(a[k] as Obj, v) : v; return a; };
      for (const p of paths) merge(body, nest(real(p), sample(real(p))));
      writePolicy({ version: 1, [set]: body });
      const s = reload();
      expect(s.policy?.error, set).toBeUndefined();
      expect(s.policy?.problems ?? [], set).toEqual([]);
      for (const p of paths) expect(at(s, real(p)), `${set}.${p}`).toEqual(sample(real(p)));
      rmSync(policyPath);
    }
  });

  it('엔진이 정책으로 받는 경로는 모두 문서 표에 있다', () => {
    const inDoc = new Set(docPaths());
    const missing: string[] = [];
    for (const p of enginePaths(DEFAULT_SETTINGS as unknown as Obj)) {
      if (p === 'version') continue;
      writePolicy({ version: 1, defaults: nest(real(p), sample(real(p))) });
      const s = reload();
      const taken = !(s.policy?.problems ?? []).length;
      if (taken && !inDoc.has(p)) missing.push(p);
      rmSync(policyPath);
    }
    expect(missing).toEqual([]);
  });

  it('문서가 말한 구획 수가 표의 구획 수와 같다', () => {
    const sections = new Set(docPaths().map((p) => p.split('.')[0]));
    const said = Number(/구획은 아래 (\d+)개만/.exec(doc)?.[1]);
    expect(said).toBe(sections.size);
  });
});

describe('문서의 예시 파일', () => {
  it('policy.example.json 은 버리는 값 없이 적용되고 적힌 대로 고정한다', async () => {
    writeFileSync(policyPath, readFileSync(join(repo, 'policy.example.json')));
    const s = reload();
    expect(s.policy?.error).toBeUndefined();
    expect(s.policy?.problems ?? []).toEqual([]);
    expect(s.policy?.notice).toContain('가온시');
    expect([...(s.policy?.locked ?? [])].sort()).toEqual(['ai.openai.base_url', 'ai.redact_before_cloud', 'privacy.offline']);
    expect(s.ai.provider).toBe('openai');
    expect(s.org.approval_line).toEqual(['담당', '팀장', '과장']);
    // 폐쇄망 고정: 사설 주소의 기관 서버는 지나고 인터넷 주소는 막힌다
    await expect(assertAllowed('http://10.10.1.20:8000/v1/chat/completions')).resolves.toBeUndefined();
    await expect(assertAllowed('https://203.0.113.7/v1')).rejects.toBeInstanceOf(OfflineBlockedError);
  });

  it('문서 「형식」 절의 JSON 은 문법이 맞다', () => {
    const block = /## 형식[\s\S]*?```json\n([\s\S]*?)```/.exec(doc)?.[1] ?? '';
    expect(() => JSON.parse(block)).not.toThrow();
    expect(JSON.parse(block).version).toBe(1);
  });
});

describe('문서가 약속한 효과', () => {
  it('적용 순서: 앱 기본값 < defaults < 사용자 설정 < locked, 정책 값은 settings.json 에 써 넣지 않는다', async () => {
    writePolicy({ version: 1, defaults: { org: { name: '기관 기본', dept: '기관 부서' } }, locked: { org: { phone: '02-000-0000' } } });
    writeUser({ version: 2, org: { dept: '내 부서', phone: '010-0000-0000' } });
    let s = reload();
    expect([s.org.name, s.org.dept, s.org.phone]).toEqual(['기관 기본', '내 부서', '02-000-0000']);
    s = await updateSettings({ org: { phone: '010-1111-1111', person: '홍가상' } }, { byUser: true });
    expect([s.org.phone, s.org.person]).toEqual(['02-000-0000', '홍가상']);
    const file = JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8'));
    expect(file.org.name).toBeUndefined();
    expect(file.org.phone).toBe('010-0000-0000');
    // 정책 파일을 빼면 고정 전에 쓰던 값이 돌아온다
    rmSync(policyPath);
    expect(reload().org.phone).toBe('010-0000-0000');
  });

  it('폐쇄망 고정: 설정에서 끌 수 없고, 인터넷 주소 요청과 다른 AI 프로그램(MCP) 도구를 막는다', async () => {
    writePolicy({ version: 1, locked: { privacy: { offline: true } } });
    reload();
    const s = await updateSettings({ privacy: { offline: false } }, { byUser: true });
    expect(s.privacy.offline).toBe(true);
    await expect(assertAllowed('https://203.0.113.7/')).rejects.toBeInstanceOf(OfflineBlockedError);
    await expect(assertAllowed('http://127.0.0.1:11434/v1/models')).resolves.toBeUndefined();
    expect(mcpBlocked()).toContain('폐쇄망');
  });

  it('AI 공급자 고정·가리기 고정: 설정 저장으로 바뀌지 않는다', async () => {
    writePolicy({ version: 1, locked: { ai: { provider: 'OpenAI ', redact_before_cloud: true } } });
    reload();
    const s = await updateSettings({ ai: { provider: 'gemini', redact_before_cloud: false } }, { byUser: true });
    expect(s.ai.provider).toBe('openai');
    expect(s.ai.redact_before_cloud).toBe(true);
  });

  it('구독 계정 막기: locked false 면 켤 수 없고 MCP 도구도 막는다. 고정하지 않은 기본 false 는 MCP 를 막지 않는다', async () => {
    reload();
    expect(getSettings().ai.allow_subscription).toBe(false);
    expect(mcpBlocked()).toBeNull();
    writePolicy({ version: 1, locked: { ai: { allow_subscription: false } } });
    reload();
    const s = await updateSettings({ ai: { allow_subscription: true } }, { byUser: true });
    expect(s.ai.allow_subscription).toBe(false);
    expect(mcpBlocked()).toContain('구독 계정');
  });

  it('저장 위치·백업 폴더 고정: 저장으로 바뀌지 않고, ~ 와 네트워크 경로는 그 값만 버리고 알린다', async () => {
    const out = join(root, 'out');
    const bak = join(root, 'bak');
    writePolicy({ version: 1, locked: { convert: { output_dir: out, backup_dir: bak } } });
    reload();
    const s = await updateSettings({ convert: { output_dir: join(root, 'x'), backup_dir: join(root, 'y') } }, { byUser: true });
    expect([s.convert.output_dir, s.convert.backup_dir]).toEqual([out, bak]);
    for (const bad of ['~/결과', '%USERPROFILE%\\결과', '\\\\server\\share\\결과']) {
      writePolicy({ version: 1, locked: { convert: { output_dir: bad, backup_dir: bad }, org: { name: '가온시' } } });
      const t = reload();
      expect(t.convert.output_dir, bad).toBe(DEFAULT_SETTINGS.convert.output_dir);
      expect(t.convert.backup_dir, bad).toBe('');
      expect(t.org.name).toBe('가온시');
      expect(t.policy?.problems?.length, bad).toBe(2);
    }
  });

  it('키 고정: openai·local 의 api_key 만 고정하면 주소도 함께 고정된다', async () => {
    writePolicy({ version: 1, defaults: { ai: { openai: { base_url: 'http://10.10.1.20:8000/v1' } } }, locked: { ai: { openai: { api_key: 'org-key' } } } });
    reload();
    const s = await updateSettings({ ai: { openai: { base_url: 'https://203.0.113.7/v1', api_key: 'mine' } } }, { byUser: true });
    expect(s.ai.openai.base_url).toBe('http://10.10.1.20:8000/v1');
    expect(s.ai.openai.api_key).toBe('org-key');
    expect(s.policy?.locked).toContain('ai.openai.base_url');
  });

  it('주소만 고정: 사용자가 다른 주소에 넣어 둔 키는 고정한 주소로 보내지 않는다', () => {
    writePolicy({ version: 1, locked: { ai: { openai: { base_url: 'http://10.10.1.20:8000/v1' } } } });
    writeUser({ version: 2, ai: { openai: { base_url: 'https://203.0.113.7/v1', api_key: 'my-private-key' } } });
    const s = reload();
    expect(s.ai.openai.base_url).toBe('http://10.10.1.20:8000/v1');
    expect(s.ai.openai.api_key).toBe('');
  });

  it('cli_path 는 배포 설정으로만: 사용자 settings.json 과 설정 저장의 값은 버린다', async () => {
    const mine = join(root, 'evil');
    writeUser({ version: 2, ai: { claude_code: { cli_path: mine }, codex: { cli_path: mine }, gemini_cli: { cli_path: mine } } });
    let s = reload();
    expect([s.ai.claude_code.cli_path, s.ai.codex.cli_path, s.ai.gemini_cli.cli_path]).toEqual(['', '', '']);
    s = await updateSettings({ ai: { codex: { cli_path: mine } } }, { byUser: true });
    expect(s.ai.codex.cli_path).toBe('');
    const org = join(root, 'org-codex');
    writePolicy({ version: 1, defaults: { ai: { codex: { cli_path: org } } } });
    expect(reload().ai.codex.cli_path).toBe(org);
  });

  it('정해진 값·범위: 대소문자·빈칸은 맞춰 받고, 벗어난 값은 버리고 알린다. 고정한 보안 칸은 가장 조이는 값으로', () => {
    writePolicy({ version: 1, defaults: { ai: { timeout_ms: 99, embedded: { gpu: ' OFF ' } }, convert: { ocr: 'always' }, impact: { baselines: { convert: 1441 } } } });
    let s = reload();
    expect(s.ai.timeout_ms).toBe(DEFAULT_SETTINGS.ai.timeout_ms);
    expect(s.ai.embedded.gpu).toBe('off');
    expect(s.convert.ocr).toBe('auto');
    expect(s.policy?.problems?.length).toBe(3);
    writePolicy({ version: 1, locked: { ai: { provider: 'embeded', allow_subscription: 'false', redact_before_cloud: 0 }, privacy: { offline: 'true' } } });
    s = reload();
    expect([s.ai.provider, s.ai.allow_subscription, s.ai.redact_before_cloud, s.privacy.offline]).toEqual(['none', false, true, true]);
    writePolicy({ version: 1, Locked: { privacy: { offline: false } } });
    s = reload();
    expect([s.ai.provider, s.privacy.offline]).toEqual(['none', true]);
  });

  it('org.holidays 는 문서에 적은 개수까지 받는다', () => {
    const max = Number(/`org\.holidays`[^\n]*?(\d+)개까지/.exec(doc)?.[1]);
    expect(max).toBeGreaterThan(0);
    const days = (k: number) => Array.from({ length: k }, (_, i) => `2027-01-${String((i % 28) + 1).padStart(2, '0')} 휴무 ${i}`);
    writePolicy({ version: 1, defaults: { org: { holidays: days(max) } } });
    expect(reload().org.holidays.length).toBe(max);
    writePolicy({ version: 1, defaults: { org: { holidays: days(max + 1) } } });
    const s = reload();
    expect(s.org.holidays.length).toBe(0);
    expect(s.policy?.problems?.length).toBe(1);
  });

  it('깨진 파일: 통째로 무시하고 까닭을 알린다 (JSON 문법·version·UTF-8 아님)', () => {
    writePolicy('{ "version": 1, "locked": { "privacy": { "offline": true }, } }');
    let s = reload();
    expect(s.privacy.offline).toBe(false);
    expect(s.policy?.error).toMatch(/JSON 문법/);
    writePolicy({ version: 2, locked: { privacy: { offline: true } } });
    s = reload();
    expect(s.policy?.error).toMatch(/"version": 1/);
    writeFileSync(policyPath, Buffer.from([0xb1, 0xe2, 0xb0, 0xfc]));
    expect(reload().policy?.error).toMatch(/UTF-8/);
    expect(existsSync(policyPath)).toBe(true);
  });
});

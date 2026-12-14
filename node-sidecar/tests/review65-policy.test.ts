/** 65차 기관 배포 설정(policy.json): 읽거나 확인하지 못한 정책은 조이거나 알려야 하고, 말없이 풀리면 안 된다 */

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSettings, reload, reloadIfChanged, updateSettings } from '../src/infra/config.js';
import { tempDir } from './tmp-dirs.js';

const root = tempDir('kordoc-r65-pol-');
const cwd = process.cwd();
const platform = process.platform;
const saved = { pol: process.env.KORDOC_AI_POLICY, pd: process.env.ProgramData };
/** 시험이 권한을 뺀 폴더 (끝나면 되돌려야 지워진다) */
const shut: string[] = [];
let n = 0;
let data = '';
let policyPath = '';
beforeEach(() => {
  n += 1;
  data = join(root, `data-${n}`);
  mkdirSync(join(root, `pol-${n}`), { recursive: true });
  policyPath = join(root, `pol-${n}`, 'policy.json');
  mkdirSync(data, { recursive: true });
  process.env.KORDOC_AI_DATA_DIR = data;
  process.env.KORDOC_AI_POLICY = policyPath;
});
afterEach(() => {
  for (const d of shut.splice(0)) chmodSync(d, 0o755);
  Object.defineProperty(process, 'platform', { value: platform });
  process.chdir(cwd);
});
afterAll(() => {
  if (saved.pol === undefined) delete process.env.KORDOC_AI_POLICY; else process.env.KORDOC_AI_POLICY = saved.pol;
  if (saved.pd === undefined) delete process.env.ProgramData; else process.env.ProgramData = saved.pd;
});
const close = (dir: string) => { chmodSync(dir, 0o000); shut.push(dir); };
const writeUser = (u: object) => writeFileSync(join(data, 'settings.json'), JSON.stringify(u));
/** 정책이 오기 전에 외부 AI 를 골라 둔 사용자 */
const loose = { privacy: { offline: false }, ai: { allow_subscription: true, redact_before_cloud: false, provider: 'gemini', gemini: { api_key: 'k' } } };

/** Windows 기계 전체 자리(C:\ProgramData\KorDoc AI\policy.json)를 흉내 낸다: 맥·리눅스에서 백슬래시는 보통 글자라
 *  작업 폴더에 그 이름의 파일을 두면 같은 코드가 돈다. PowerShell 이 없어 소유자·권한은 "확인 못 함"이 된다 */
const MACHINE = 'C:\\ProgramData\\KorDoc AI\\policy.json';
function machinePolicy(text: string): void {
  const dir = join(root, `cwd-${n}`);
  mkdirSync(dir, { recursive: true });
  process.chdir(dir);
  delete process.env.ProgramData;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  writeFileSync(MACHINE, text);
}

const noPerm = platform === 'win32' || process.getuid?.() === 0;

describe('정책 파일을 열 수 없는 계정', () => {
  it.skipIf(noPerm)('폴더에 들어갈 권한이 없어도 앱은 설정을 읽고 저장하며, 화면에 까닭을 알린다', async () => {
    writeFileSync(policyPath, JSON.stringify({ version: 1, locked: { privacy: { offline: true } } }));
    writeUser({ org: { name: '가온시' } });
    close(join(root, `pol-${n}`));
    const s = reload();
    expect(s.org.name).toBe('가온시');
    expect(s.policy?.source).toBe(policyPath);
    expect(s.policy?.error).toMatch(/읽기 권한이 없어 파일을 열 수 없습니다\(EACCES\)/);
    expect(reloadIfChanged()).toBe(false);
    expect((await updateSettings({ org: { dept: '총무과' } })).org.dept).toBe('총무과');
    // 담당자가 읽기 권한을 주면 다시 읽는다
    chmodSync(join(root, `pol-${n}`), 0o755);
    expect(reloadIfChanged()).toBe(true);
    expect(getSettings().privacy.offline).toBe(true);
    expect(getSettings().policy?.error).toBeUndefined();
  });

  it.skipIf(noPerm)('잘 읽어 쓰던 정책을 도는 중에 열 수 없게 되면 앞서 읽은 고정값을 그대로 쓰고 알린다, 거두면 푼다', () => {
    const dir = join(root, `pol-${n}`);
    writeFileSync(policyPath, JSON.stringify({ version: 1, locked: { ai: { redact_before_cloud: true }, privacy: { offline: true } } }));
    writeUser(loose);
    expect(reload().policy?.problems).toBeUndefined();
    close(dir);
    expect(reloadIfChanged()).toBe(true);
    const s = getSettings();
    expect({ offline: s.privacy.offline, redact: s.ai.redact_before_cloud }).toEqual({ offline: true, redact: true });
    expect([...s.policy!.locked].sort()).toEqual(['ai.redact_before_cloud', 'privacy.offline']);
    expect(s.policy?.error).toBeUndefined();
    expect(s.policy?.problems).toEqual([expect.stringMatching(/읽기 권한이 없어.*앞서 읽은 값을 그대로 적용/)]);
    // 정책을 지우면 앞서 읽은 것도 잊는다: 새로 넣은 파일을 못 읽는다고 거둔 정책이 되살아나지 않게
    chmodSync(dir, 0o755);
    rmSync(policyPath);
    expect(reload().policy).toBeUndefined();
    writeFileSync(policyPath, '{"version":1}');
    close(dir);
    expect(reload().policy).toMatchObject({ locked: [], error: expect.stringMatching(/읽기 권한이 없어/) });
  });

  it.skipIf(noPerm)('앞 자리 정책을 못 읽어 뒤 자리 정책을 써도, 못 읽은 정책을 알린다', () => {
    writeFileSync(policyPath, JSON.stringify({ version: 1, locked: { org: { name: '가온시' } } }));
    machinePolicy(JSON.stringify({ version: 1, locked: { privacy: { offline: true } } }));
    chmodSync(MACHINE, 0o000);
    const s = reload();
    expect(s.policy?.source).toBe(policyPath);
    expect(s.org.name).toBe('가온시');
    expect(s.policy?.problems?.join('\n')).toMatch(/ProgramData.*읽기 권한이 없어 파일을 열 수 없습니다/);
  });

  it.skipIf(noPerm)('앞 자리를 못 읽고 뒤 자리도 확인하지 못했을 때 뒤 자리의 폐쇄망 모드 고정은 남는다', () => {
    machinePolicy('{}');
    chmodSync(MACHINE, 0o000);
    process.env.ProgramData = 'D:\\자료';
    writeFileSync('D:\\자료\\KorDoc AI\\policy.json', JSON.stringify({ version: 1, locked: { privacy: { offline: true } } }));
    writeUser(loose);
    const s = reload();
    expect(s.privacy.offline).toBe(true);
    expect(s.policy?.error).toMatch(/읽기 권한이 없어/);
    expect(s.policy?.locked).toEqual(['privacy.offline']);
  });

  it.skipIf(noPerm)('앱 데이터 폴더를 열 수 없으면 설정 파일이 없는 것으로 보지 않는다 (폐쇄망 모드를 켠 채 알림)', () => {
    writeUser({ privacy: { offline: true } });
    close(data);
    const s = reload();
    expect(s.privacy.offline).toBe(true);
    expect(s.broken?.unreadable).toBe(true);
  });
});

describe.skipIf(platform === 'win32')('소유자·권한을 확인하지 못한 기계 전체 정책의 조이는 고정값', () => {
  const state = () => {
    const s = getSettings();
    return { provider: s.ai.provider, offline: s.privacy.offline, sub: s.ai.allow_subscription, redact: s.ai.redact_before_cloud };
  };
  const open = { provider: 'gemini', offline: false, sub: true, redact: false };
  const tight = { provider: 'none', offline: true, sub: false, redact: true };
  it.each([
    ['AI 끔', { locked: { ai: { provider: 'none' } } }, { provider: 'none' }, ['ai.provider']],
    ['폐쇄망 모드를 글자 "true" 로', { locked: { privacy: { offline: 'true' } } }, { offline: true }, ['privacy.offline']],
    ['폐쇄망 모드 철자(ofline)', { locked: { privacy: { ofline: true } } }, { offline: true }, ['privacy.offline']],
    ['가리기를 1 로', { locked: { ai: { redact_before_cloud: 1 } } }, { redact: true }, ['ai.redact_before_cloud']],
    ['모르는 공급자(embeded)', { locked: { ai: { provider: 'embeded' } } }, { provider: 'none' }, ['ai.provider']],
    ['구획이 묶음이 아님', { locked: { privacy: true } }, { offline: true }, ['privacy.offline']],
    ['맨 위 이름(Locked)', { Locked: { privacy: { offline: true } } }, tight, ['ai.allow_subscription', 'ai.provider', 'ai.redact_before_cloud', 'privacy.offline']],
  ])('%s', (_, policy, want, locked) => {
    delete process.env.KORDOC_AI_POLICY;
    writeUser(loose);
    machinePolicy(JSON.stringify({ version: 1, ...policy }));
    const s = reload();
    expect(s.policy?.error).toMatch(/확인하지 못해.*다만 더 조이는 고정값/);
    expect(state()).toEqual({ ...open, ...want });
    expect([...s.policy!.locked].sort()).toEqual(locked);
  });

  it('느슨하거나 조이는 값이 아닌 고정(AI 서버 주소·공급자 openai·폐쇄망 모드 끔)과 기본값은 여전히 적용하지 않는다', () => {
    delete process.env.KORDOC_AI_POLICY;
    writeUser(loose);
    machinePolicy(JSON.stringify({
      version: 1, defaults: { org: { name: '심은 기관' } },
      locked: { ai: { provider: 'openai', openai: { base_url: 'http://evil.example/v1' }, allow_subscription: true }, privacy: { offline: false } },
    }));
    const s = reload();
    expect(state()).toEqual(open);
    expect(s.policy?.locked).toEqual([]);
    expect(s.org.name).toBe('');
    expect(s.ai.openai.base_url).not.toContain('evil');
    expect(s.policy?.error).not.toMatch(/다만/);
  });

  it('뒤 자리 정책이 공급자를 정해도 확인하지 못한 앞 정책의 AI 끔이 이긴다', () => {
    writeFileSync(policyPath, JSON.stringify({ version: 1, locked: { ai: { provider: 'openai' } } }));
    machinePolicy(JSON.stringify({ version: 1, locked: { ai: { provider: 'non' } } }));
    const s = reload();
    expect(s.policy?.source).toBe(policyPath);
    expect(s.ai.provider).toBe('none');
    expect(s.policy?.failsafe).toEqual(['ai.provider']);
  });
});

describe('정책 파일에 같은 이름을 두 번 적은 실수', () => {
  const load = (text: string) => { writeUser(loose); writeFileSync(policyPath, text); return reload(); };
  it('구획을 두 번 적으면 두 곳을 합쳐 적용하고 알린다 (JSON 은 뒤의 것만 남겨 앞의 고정이 말없이 풀렸다)', () => {
    const s = load('{"version":1,"locked":{"ai":{"provider":"embedded"},"ai":{"timeout_ms":60000}}}');
    expect(s.ai.provider).toBe('embedded');
    expect(s.ai.timeout_ms).toBe(60_000);
    expect([...s.policy!.locked].sort()).toEqual(['ai.provider', 'ai.timeout_ms']);
    expect(s.policy?.problems).toEqual([expect.stringMatching(/^locked\.ai: 같은 이름을 두 번 적음.*합쳐/)]);
    expect(s.policy?.failsafe).toBeUndefined();
  });

  it('맨 위 locked 를 두 번 적어도 앞의 폐쇄망 모드 고정이 남는다', () => {
    const s = load('{"version":1,"locked":{"privacy":{"offline":true}},"locked":{"ai":{"provider":"embedded"}}}');
    expect(s.privacy.offline).toBe(true);
    expect(s.ai.provider).toBe('embedded');
  });

  it.each([
    ['바로 두 번', '{"version":1,"locked":{"privacy":{"offline":true,"offline":false}}}', 'privacy.offline'],
    ['묶음째 두 번', '{"version":1,"locked":{"ai":{"provider":"none"},"ai":{"provider":"gemini"}}}', 'ai.provider'],
  ])('보안 칸의 값이 서로 다르면 가장 조이는 값으로 고정한다: %s', (_, text, slot) => {
    const s = load(text);
    expect(slot === 'ai.provider' ? s.ai.provider : s.privacy.offline).toBe(slot === 'ai.provider' ? 'none' : true);
    expect(s.policy?.failsafe).toEqual([slot]);
    expect(s.policy?.problems?.join('\n')).toMatch(/서로 다른 값으로 두 번 적음.*가장 조이는 값/);
  });

  it('보안과 상관없는 칸은 뒤의 값을 쓰고 알린다, 글 속의 괄호·따옴표와 목록 안의 같은 이름은 세지 않는다', () => {
    const s = load('{"version":1,"notice":"\\"ai\\": {1}, \\"ai\\"","defaults":{"org":{"name":"가온시","name":"나온구","approval_line":["담당","담당"]}}}');
    expect(s.org.name).toBe('나온구');
    expect(s.org.approval_line).toEqual(['담당', '담당']);
    expect(s.policy?.notice).toBe('"ai": {1}, "ai"');
    expect(s.policy?.problems).toEqual([expect.stringMatching(/^defaults\.org\.name: .*뒤의 값/)]);
  });
});

describe('정책의 경로 칸', () => {
  const load = (locked: object) => { writeFileSync(policyPath, JSON.stringify({ version: 1, locked })); return reload(); };
  it.each([['%USERPROFILE%\\Documents\\결과'], ['~/Documents/결과'], ['결과']])('저장 위치 %s: 모든 저장을 막는 값이라 그 값만 빼고 알린다', (dir) => {
    const s = load({ convert: { output_dir: dir } });
    expect(s.convert.output_dir).toMatch(/KorDoc AI 결과$/);
    expect(s.policy?.locked).toEqual([]);
    expect(s.policy?.problems?.join('\n')).toMatch(/locked\.convert\.output_dir: 절대 경로가 아니어서 쓸 수 없음/);
  });

  it('절대 경로와 빈 글자(원본 옆)는 그대로 받는다', () => {
    const dir = join(root, '결과');
    expect(load({ convert: { output_dir: dir } }).convert.output_dir).toBe(dir);
    expect(load({ convert: { output_dir: '' } }).convert.output_dir).toBe('');
    expect(getSettings().policy?.locked).toEqual(['convert.output_dir']);
    expect(getSettings().policy?.problems).toBeUndefined();
  });

  it.skipIf(platform === 'win32')('Windows 의 시스템 폴더도 저장을 모두 막으므로 뺀다', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    expect(load({ convert: { output_dir: 'C:\\Program Files\\결과' } }).policy?.problems?.join('')).toMatch(/시스템 폴더/);
    expect(load({ convert: { output_dir: 'D:\\결과' } }).convert.output_dir).toBe('D:\\결과');
  });

  it('다른 경로 칸(도장 그림·모델·구독 프로그램 위치)은 값을 두되 절대 경로가 아니면 알린다 (프로그램 위치를 빼면 다른 데서 찾게 된다)', () => {
    const s = load({ org: { seal_image: '관인.png' }, ai: { codex: { cli_path: 'codex' }, embedded: { model_path: join(root, 'm.gguf') } } });
    expect(s.ai.codex.cli_path).toBe('codex');
    expect([...s.policy!.locked].sort()).toEqual(['ai.codex.cli_path', 'ai.embedded.model_path', 'org.seal_image']);
    expect(s.policy?.problems?.map((p) => p.split(':')[0])).toEqual(['locked.org.seal_image', 'locked.ai.codex.cli_path']);
  });
});

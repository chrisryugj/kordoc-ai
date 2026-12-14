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

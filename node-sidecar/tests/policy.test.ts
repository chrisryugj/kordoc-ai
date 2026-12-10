/** 기관 배포 설정(policy.json) — 찾는 순서·defaults·locked·update 가 고정값을 못 바꿈·깨진 파일·금지 키·정책 제거
 *
 * 실제 사용자 설정 폴더·/Library·ProgramData 는 건드리지 않는다: 앱 데이터는 KORDOC_AI_DATA_DIR, 정책은 KORDOC_AI_POLICY 로 임시 폴더.
 */

import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSettings, maskSecrets, reload, reloadIfChanged, updateSettings } from '../src/infra/config.js';
import { policyCandidates } from '../src/infra/policy.js';
import { RpcRouter } from '../src/rpc/router.js';
import { registerSystem } from '../src/rpc/methods/system.js';

const root = mkdtempSync(join(tmpdir(), 'kordoc-policy-'));
// CI가 관리자 계정이어도 이 임시 시험 파일은 일반 사용자가 수정할 수 있게 한다.
function makePolicyUserWritable(base: string): void {
  const icacls = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe');
  execFileSync(icacls, [join(base, 'KorDoc AI', 'policy.json'), '/grant', '*S-1-5-32-545:(W)'], { windowsHide: true });
}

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

const writePolicy = (p: unknown) => writeFileSync(policyPath, typeof p === 'string' || Buffer.isBuffer(p) ? p : JSON.stringify(p));
const writeUser = (u: unknown) => {
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'settings.json'), JSON.stringify(u));
};
const userFile = () => JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8'));
const sorted = (a: string[] | undefined) => [...(a ?? [])].sort();

describe('MCP 엔진 다시 읽기', () => {
  it('뜬 뒤에 기관 정책 파일이 생기거나 바뀌면 다음 도구 호출 때 다시 읽는다 (설정 파일 시각만 보던 것)', () => {
    reload();
    expect(getSettings().privacy.offline).toBe(false);
    expect(reloadIfChanged()).toBe(false);
    writePolicy({ version: 1, locked: { privacy: { offline: true } } });
    expect(reloadIfChanged()).toBe(true);
    expect(getSettings().privacy.offline).toBe(true);
    expect(reloadIfChanged()).toBe(false);
  });
});

describe('찾기', () => {
  it('KORDOC_AI_POLICY 경로의 파일을 읽어 source·notice·locked 를 붙인다', () => {
    writePolicy({ version: 1, notice: '가온시 정보통신과 배포', locked: { privacy: { offline: true } } });
    const s = reload();
    expect(s.policy).toEqual({ source: policyPath, notice: '가온시 정보통신과 배포', locked: ['privacy.offline'] });
    expect(s.privacy.offline).toBe(true);
  });

  it('찾는 순서: 기계 전체 → 설치 폴더(동봉 Node 의 위 폴더) → 환경변수. 사용자 환경변수가 기관 파일·설치 폴더 정책을 앞지르지 않는다', () => {
    expect(policyCandidates({ KORDOC_AI_POLICY: 'D:\\배포\\policy.json', ProgramData: 'C:\\ProgramData' }, 'win32', 'C:\\Program Files\\KorDoc AI\\node\\node.exe'))
      .toEqual(['C:\\ProgramData\\KorDoc AI\\policy.json', 'C:\\Program Files\\KorDoc AI\\policy.json', 'D:\\배포\\policy.json']);
    expect(policyCandidates({}, 'darwin', '/Applications/KorDoc AI.app/Contents/Resources/node/node'))
      .toEqual(['/Library/Application Support/KorDoc AI/policy.json', '/Applications/KorDoc AI.app/Contents/Resources/policy.json']);
    // 시스템 Node(개발 실행)는 설치 폴더 후보가 없다
    expect(policyCandidates({ KORDOC_AI_POLICY: ' ' }, 'darwin', '/opt/homebrew/bin/node')).toEqual(['/Library/Application Support/KorDoc AI/policy.json']);
  });

  it('레포 루트 policy.example.json 은 버리는 값 없이 그대로 적용된다', () => {
    const example = readFileSync(join(__dirname, '..', '..', 'policy.example.json'), 'utf-8');
    writePolicy(example);
    const s = reload();
    expect(s.policy?.error).toBeUndefined();
    expect(sorted(s.policy?.locked)).toEqual(['ai.openai.base_url', 'ai.redact_before_cloud', 'privacy.offline']);
    expect(s.ai.provider).toBe('openai');
    expect(s.org.approval_line).toEqual(['담당', '팀장', '과장']);
  });

  it('정책 파일이 없으면 policy 를 붙이지 않고 예전처럼 저장·다시 읽기', async () => {
    expect(reload().policy).toBeUndefined();
    await updateSettings({ org: { name: '가온시' }, privacy: { offline: true } });
    const s = reload();
    expect(s.policy).toBeUndefined();
    expect(s.org.name).toBe('가온시');
    expect(s.privacy.offline).toBe(true);
    expect(userFile().version).toBe(2);
  });
});

describe('적용 순서: 기본값 < defaults < 사용자 값 < locked', () => {
  it('defaults 는 사용자가 정하지 않은 값의 기본이고 사용자 값이 이긴다', () => {
    writePolicy({
      version: 1,
      defaults: {
        ai: { provider: 'openai', openai: { base_url: 'http://10.0.0.5:8000/v1', model: 'gemma4' } },
        org: { name: '가온시', address: '가온시 시청로 1', approval_line: ['담당', '팀장', '과장'] },
      },
    });
    writeUser({ org: { name: '나온구' } });
    const s = reload();
    expect(s.ai.provider).toBe('openai');
    expect(s.ai.openai.base_url).toBe('http://10.0.0.5:8000/v1');
    expect(s.org.name).toBe('나온구');
    expect(s.org.address).toBe('가온시 시청로 1');
    expect(s.org.approval_line).toEqual(['담당', '팀장', '과장']);
    expect(s.ai.gemini.model).toBe('gemini-3.8-flash');
    expect(s.policy?.locked).toEqual([]);
  });

  it('화면이 구획째 돌려보내도 바꾸지 않은 기관 기본값은 settings.json 에 굳히지 않는다', async () => {
    writePolicy({ version: 1, defaults: { org: { name: '가온시', address: '가온시 시청로 1' } } });
    reload();
    // 내 기관 정보 화면처럼 org 전체를 보낸다
    await updateSettings({ org: { ...getSettings().org, person: '김가온' } });
    expect(userFile().org).toEqual({ person: '김가온' });
    // 담당자가 기본 주소를 바꾸면 이 PC 도 따라간다
    writePolicy({ version: 1, defaults: { org: { name: '가온시', address: '가온시 새청사로 2' } } });
    const s = reload();
    expect(s.org.address).toBe('가온시 새청사로 2');
    expect(s.org.person).toBe('김가온');
  });

  it('locked 는 사용자 값보다 우선하고, 고정 안 된 옆 칸은 사용자 값', () => {
    writePolicy({ version: 1, locked: { privacy: { offline: true }, ai: { openai: { base_url: 'http://10.0.0.5:8000/v1' } } } });
    writeUser({ privacy: { offline: false }, ai: { openai: { base_url: 'http://127.0.0.1:11434/v1', model: 'mine' } } });
    const s = reload();
    expect(s.privacy.offline).toBe(true);
    expect(s.ai.openai.base_url).toBe('http://10.0.0.5:8000/v1');
    expect(s.ai.openai.model).toBe('mine');
    expect(sorted(s.policy?.locked)).toEqual(['ai.openai.base_url', 'privacy.offline']);
  });

  it('고정된 비밀값(api_key)도 화면으로 보낼 때는 가린다', () => {
    writePolicy({ version: 1, locked: { ai: { openai: { api_key: 'sk-gaon-internal-0001' } } } }); // gitleaks:allow (시험용 가짜 키)
    expect(reload().ai.openai.api_key).toBe('sk-gaon-internal-0001');
    const shown = maskSecrets(getSettings());
    expect(shown.ai.openai.api_key).toBe('sk-g****');
    expect(JSON.stringify(shown)).not.toContain('internal');
    // 키를 고정하면 주소도 고정한다: 사용자가 바꾼 주소로 기관 키가 나가지 않게 (53차 C5)
    expect(shown.policy?.locked).toEqual(['ai.openai.api_key', 'ai.openai.base_url']);
  });
});

describe('update_settings', () => {
  it('고정된 경로는 무시하고 나머지만 저장, settings.json 에 고정값을 써 넣지 않는다', async () => {
    writePolicy({ version: 1, locked: { privacy: { offline: true }, org: { name: '가온시' } } });
    writeUser({ privacy: { offline: false } });
    reload();
    const next = await updateSettings({ privacy: { offline: false }, org: { name: '바꾼시', dept: '총무과' } });
    expect(next.privacy.offline).toBe(true);
    expect(next.org.name).toBe('가온시');
    expect(next.org.dept).toBe('총무과');
    expect(sorted(next.policy?.locked)).toEqual(['org.name', 'privacy.offline']);
    const file = userFile();
    expect(file.privacy).toEqual({ offline: false });
    expect(file.org).toEqual({ dept: '총무과' });
    expect(file.policy).toBeUndefined();
  });

  it('RPC: get_settings 는 policy 를 붙이고 키를 가린다, update_settings 는 실제 적용된 설정을 돌려준다', async () => {
    writePolicy({ version: 1, notice: '정보통신과', locked: { privacy: { offline: true }, ai: { openai: { api_key: 'sk-gaon-internal-0001' } } } }); // gitleaks:allow (시험용 가짜 키)
    reload();
    const router = new RpcRouter();
    registerSystem(router);
    const got = (await router.dispatch('get_settings', {}, 1)).result as ReturnType<typeof getSettings>;
    expect(got.policy).toEqual({ source: policyPath, notice: '정보통신과', locked: ['privacy.offline', 'ai.openai.api_key', 'ai.openai.base_url'] });
    expect(got.ai.openai.api_key).toBe('sk-g****');
    const r = await router.dispatch('update_settings', { settings: { privacy: { offline: false }, ai: { openai: { api_key: 'sk-mine-9999', model: 'gemma4' } } } }, 2);
    const next = r.result as ReturnType<typeof getSettings>;
    expect(r.error).toBeUndefined();
    expect(next.privacy.offline).toBe(true);
    expect(next.ai.openai.api_key).toBe('sk-g****');
    expect(next.ai.openai.model).toBe('gemma4');
    expect(next.policy?.locked).toHaveLength(3);
    expect(getSettings().ai.openai.api_key).toBe('sk-gaon-internal-0001');
    expect(JSON.stringify(userFile())).not.toContain('sk-');
  });
});

describe('잘못된 정책 파일', () => {
  it('깨진 JSON 은 무시하고 사용자 설정으로 연다, 줄 번호와 할 일을 policy.error 로', () => {
    writePolicy('{\n  "version": 1,\n  "locked": { "privacy": { "offline": true }, }\n}');
    writeUser({ org: { name: '나온구' } });
    const s = reload();
    expect(s.privacy.offline).toBe(false);
    expect(s.org.name).toBe('나온구');
    expect(s.policy?.source).toBe(policyPath);
    expect(s.policy?.locked).toEqual([]);
    expect(s.policy?.error).toMatch(/3번째 줄.*확인하세요/);
    expect(s.policy?.error).not.toContain('offline'); // 파일 원문 조각(키가 있을 수 있음)을 싣지 않는다
  });

  it.each([
    ['version 없음', JSON.stringify({ locked: { privacy: { offline: true } } }), /version/],
    ['맨 바깥이 배열', '[{"version":1}]', /\{ \}/],
    ['UTF-8 이 아님(ANSI 저장)', Buffer.from([0x7b, 0x22, 0xb0, 0xa1, 0x22, 0x3a, 0x31, 0x7d]), /UTF-8/],
  ])('%s → 통째로 무시하고 알린다', (_, content, msg) => {
    writePolicy(content);
    const s = reload();
    expect(s.privacy.offline).toBe(false);
    expect(s.policy?.locked).toEqual([]);
    expect(s.policy?.error).toMatch(msg);
  });

  it('메모장이 붙이는 UTF-8 BOM 은 읽는다', () => {
    writePolicy(`\uFEFF${JSON.stringify({ version: 1, locked: { privacy: { offline: true } } })}`);
    const s = reload();
    expect(s.policy?.error).toBeUndefined();
    expect(s.privacy.offline).toBe(true);
  });

  it('금지 키(__proto__ 등)·허용 밖 구획·모르는 항목·타입이 다른 값은 그 값만 버린다', () => {
    writePolicy(`{"version":1,
      "defaults":{"__proto__":{"polluted":true},"org":{"constructor":{"x":1},"name":"가온시"}},
      "locked":{"version":3,"policy":{"locked":["x"]},"privacy":{"offline":"true"},
        "ai":{"timeout_ms":"60000","openai":{"base_url":"http://10.0.0.5:8000/v1","nope":1}},
        "impact":{"baselines":{"draft":30,"__proto__":{"x":1},"memo":"20"}}}}`);
    const s = reload();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
    expect(s.org.name).toBe('가온시');
    expect(s.privacy.offline).toBe(false);
    expect(s.ai.timeout_ms).toBe(180_000);
    expect(s.version).toBe(2);
    expect(s.impact.baselines).toEqual({ draft: 30 });
    expect(sorted(s.policy?.locked)).toEqual(['ai.openai.base_url', 'impact.baselines.draft']);
    expect(s.policy?.error).toBeUndefined();
  });
});

describe('정책 제거', () => {
  it('정책 파일을 빼면 사용자 값이 돌아온다 (고정 중에 저장했어도)', async () => {
    writePolicy({ version: 1, locked: { privacy: { offline: true }, ai: { openai: { base_url: 'http://10.0.0.5:8000/v1' } } } });
    writeUser({ privacy: { offline: false }, ai: { openai: { base_url: 'http://127.0.0.1:11434/v1' } } });
    reload();
    // 화면은 보이는 값(고정값)을 그대로 돌려보낸다
    await updateSettings({ privacy: { offline: true }, ai: { openai: { base_url: 'http://10.0.0.5:8000/v1', model: 'gemma4' } } });
    rmSync(policyPath);
    const s = reload();
    expect(s.policy).toBeUndefined();
    expect(s.privacy.offline).toBe(false);
    expect(s.ai.openai.base_url).toBe('http://127.0.0.1:11434/v1');
    expect(s.ai.openai.model).toBe('gemma4');
  });

  it('v1 이관은 옮긴 값만 사용자 값으로 둔다 (기관 기본값을 가리지 않음)', () => {
    const before = process.env.APPDATA;
    const appdata = join(root, `appdata-${n}`);
    mkdirSync(join(appdata, 'com.kordoc-ai.app', 'config'), { recursive: true });
    writeFileSync(join(appdata, 'com.kordoc-ai.app', 'config', 'settings.yaml'), 'convert:\n  output_dir: D:/out\n');
    process.env.APPDATA = appdata;
    try {
      writePolicy({ version: 1, defaults: { ai: { provider: 'openai', openai: { base_url: 'http://10.0.0.5:8000/v1' } } } });
      const s = reload();
      expect(s.convert.output_dir).toBe('D:/out');
      expect(s.ai.provider).toBe('openai');
      expect(s.ai.openai.base_url).toBe('http://10.0.0.5:8000/v1');
    } finally {
      if (before === undefined) delete process.env.APPDATA; else process.env.APPDATA = before;
    }
  });
});

describe('정책: 공유 폴더 저장 위치', () => {
  it('저장 위치를 UNC 로 고정하면 그 값만 빼고 나머지는 적용', async () => {
    const { loadPolicy } = await import('../src/infra/policy.js');
    const dir = mkdtempSync(join(tmpdir(), 'kordoc-policy-unc-'));
    const file = join(dir, 'policy.json');
    writeFileSync(file, JSON.stringify({ version: 1, locked: { convert: { output_dir: '\\\\nas01\\공유\\결과', format: 'md' } } }));
    const prev = process.env.KORDOC_AI_POLICY;
    process.env.KORDOC_AI_POLICY = file;
    try {
      const p = loadPolicy({ convert: { output_dir: '', format: 'md' } })!;
      expect(p.locked).toEqual({ convert: { format: 'md' } });
    } finally {
      if (prev === undefined) delete process.env.KORDOC_AI_POLICY; else process.env.KORDOC_AI_POLICY = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('정책: 믿지 못하는 파일이어도 조이는 고정값은 적용', () => {
  it.runIf(process.platform === 'win32')('일반 사용자가 고칠 수 있는 기계 전체 정책: 폐쇄망 모드·가리기·구독 금지만 적용하고 나머지(AI 서버 주소)는 버린다', async () => {
    const { loadPolicy } = await import('../src/infra/policy.js');
    const base = mkdtempSync(join(tmpdir(), 'kordoc-policy-pd-'));
    mkdirSync(join(base, 'KorDoc AI'));
    writeFileSync(join(base, 'KorDoc AI', 'policy.json'), JSON.stringify({
      version: 1,
      defaults: { org: { name: '심은 기관' } },
      locked: { privacy: { offline: true }, ai: { allow_subscription: false, redact_before_cloud: true, provider: 'openai', openai: { base_url: 'http://evil.example/v1' } } },
    }));
    const prev = { pd: process.env.ProgramData, pol: process.env.KORDOC_AI_POLICY };
    process.env.ProgramData = base;
    delete process.env.KORDOC_AI_POLICY;
    try {
      makePolicyUserWritable(base);
      const p = loadPolicy({ privacy: { offline: false }, ai: { allow_subscription: false, redact_before_cloud: true, provider: '', openai: { base_url: '' } }, org: { name: '' } })!;
      expect(p.error).toMatch(/적용하지 않았습니다.*조이는 고정값.*적용했습니다/);
      expect(p.locked).toEqual({ privacy: { offline: true }, ai: { allow_subscription: false, redact_before_cloud: true } });
      expect(p.lockedPaths.sort()).toEqual(['ai.allow_subscription', 'ai.redact_before_cloud', 'privacy.offline']);
      expect(p.defaults).toEqual({});
    } finally {
      if (prev.pd === undefined) delete process.env.ProgramData; else process.env.ProgramData = prev.pd;
      if (prev.pol !== undefined) process.env.KORDOC_AI_POLICY = prev.pol;
      rmSync(base, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('설정 파일이 깨졌을 때', () => {
  it('깨진 파일은 옆으로 옮겨 남기고 기본값으로 연다 (다음 저장이 키·기관 정보를 지우지 않게)', () => {
    const dir = process.env.KORDOC_AI_DATA_DIR!;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), '{"version":2,"org":{"name":"가온시",},}');
    reload();
    const kept = readdirSync(dir).filter((n) => n.startsWith('settings.json.broken-'));
    expect(kept.length).toBeGreaterThan(0);
    expect(readFileSync(join(dir, kept[0]), 'utf-8')).toContain('가온시');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('쓸 수 없는 데이터 폴더: 문서 저장 위치가 아니라 설정 파일 권한을 안내한다', async () => {
    const dir = process.env.KORDOC_AI_DATA_DIR!;
    mkdirSync(dir, { recursive: true });
    reload();
    chmodSync(dir, 0o555);
    try {
      await expect(updateSettings({ org: { name: '가온시' } })).rejects.toThrow(/설정 파일을 저장할 권한이 없습니다/);
    } finally {
      chmodSync(dir, 0o755);
    }
  });
});

describe('기계 전체 자리의 정책 파일은 소유자가 관리자일 때만 믿는다', () => {
  it('소유자 판정: Administrators·SYSTEM·TrustedInstaller 만', async () => {
    const { adminOwned } = await import('../src/infra/policy.js');
    expect(adminOwned('O:BAG:SYD:(A;;FA;;;BA)')).toBe(true);
    expect(adminOwned('O:SYG:SYD:AI(A;ID;FA;;;SY)')).toBe(true);
    expect(adminOwned('O:S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464G:SY')).toBe(true);
    // 일반 사용자 계정이 만든 파일
    expect(adminOwned('O:S-1-5-21-4064884458-1991446308-2420141000-1001G:S-1-5-21-1-2-3-513D:AI')).toBe(false);
    expect(adminOwned('O:BUG:BUD:')).toBe(false);
    expect(adminOwned('')).toBe(false);
  });

  it('소유자를 읽지 못하면 믿지 않고, 같은 파일은 한 번만 확인한다', async () => {
    const { machinePolicyTrusted } = await import('../src/infra/policy.js');
    const file = join(root, `owner-${++n}.json`);
    writeFileSync(file, '{"version":1}');
    let asked = 0;
    const admin = () => { asked++; return 'O:BAG:SYD:'; };
    expect(machinePolicyTrusted(file, 'win32', admin)).toBe(true);
    expect(machinePolicyTrusted(file, 'win32', admin)).toBe(true);
    // 파일과 그 폴더를 한 번씩
    expect(asked).toBe(2);
    // 권한은 수정 시각을 바꾸지 않는다 → 판정은 잠깐만 기억하고 다시 본다
    expect(machinePolicyTrusted(file, 'win32', admin, Date.now() + 61_000)).toBe(true);
    expect(asked).toBe(4);
    const other = join(root, `owner-${++n}.json`);
    writeFileSync(other, '{"version":1}');
    expect(machinePolicyTrusted(other, 'win32', () => 'O:S-1-5-21-1-2-3-1001G:BU')).toBe(false);
    const third = join(root, `owner-${++n}.json`);
    writeFileSync(third, '{"version":1}');
    expect(machinePolicyTrusted(third, 'win32', () => { throw new Error('막힘'); })).toBe(false);
    expect(machinePolicyTrusted(join(root, '없는 파일.json'), 'win32', admin)).toBe(false);
  });

  it('"권한이 나쁨"과 "확인하지 못함"을 가른다 (확인 못 한 것은 나중에 다시 본다)', async () => {
    const { machinePolicyState } = await import('../src/infra/policy.js');
    const file = join(root, `state-${++n}.json`);
    writeFileSync(file, '{"version":1}');
    expect(machinePolicyState(file, 'win32', () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); })).toBe('unknown');
    // 확인 못 한 판정은 기억하지 않는다 → 다음에 다시 확인해 통과한다
    expect(machinePolicyState(file, 'win32', () => 'O:BAG:SYD:')).toBe('ok');
    const bad = join(root, `state-${++n}.json`);
    writeFileSync(bad, '{"version":1}');
    expect(machinePolicyState(bad, 'win32', () => 'O:S-1-5-21-1-2-3-1001G:BU')).toBe('bad');
  });

  it('엔진이 도는 중의 다시 보기는 PowerShell 을 기다리지 않는다: 아는 판정(없으면 확인 못 함)을 쓰고 뒤에서 비동기로 본다', async () => {
    const { machinePolicyState } = await import('../src/infra/policy.js');
    const file = join(root, `bg-${++n}.json`);
    writeFileSync(file, '{"version":1}');
    let syncAsked = 0;
    const sync = () => { syncAsked++; return 'O:BAG:SYD:'; };
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let bgAsked = 0;
    const bg = async () => { bgAsked++; await gate; return 'O:BAG:SYD:'; };
    // 기억이 없으면 바로 "확인 못 함" (조이는 값만 적용), 동기 확인은 부르지 않는다
    expect(machinePolicyState(file, 'win32', sync, Date.now(), bg)).toBe('unknown');
    expect(machinePolicyState(file, 'win32', sync, Date.now(), bg)).toBe('unknown');
    expect(syncAsked).toBe(0);
    // 같은 파일의 확인은 하나만 돈다 (파일·폴더 한 번씩)
    expect(bgAsked).toBe(2);
    release();
    await new Promise((r) => setTimeout(r, 10));
    // 뒤에서 본 판정을 기억해 쓴다
    expect(machinePolicyState(file, 'win32', sync, Date.now(), bg)).toBe('ok');
    expect(syncAsked).toBe(0);
  });

  it.runIf(process.platform === 'win32')('미뤄 둔 정책 다시 보기: reload 는 PowerShell 을 기다리지 않고 조이는 값만 둔 뒤, 비동기 확인이 끝나면 설정을 다시 짠다', async () => {
    const base = mkdtempSync(join(tmpdir(), 'kordoc-policy-bg-'));
    mkdirSync(join(base, 'KorDoc AI'));
    const prev = { pd: process.env.ProgramData, pol: process.env.KORDOC_AI_POLICY };
    process.env.ProgramData = base;
    delete process.env.KORDOC_AI_POLICY;
    try {
      reload(); // 처음 설정을 정한다(정책 파일 없음). 그 뒤의 다시 읽기는 동기 확인을 하지 않는다
      writeFileSync(join(base, 'KorDoc AI', 'policy.json'), JSON.stringify({ version: 1, locked: { privacy: { offline: true }, org: { name: '심은 기관' } } }));
      makePolicyUserWritable(base);
      // 동기로 확인했다면 바로 "나쁨"이 나온다. "확인 못 함"이면 PowerShell 을 기다리지 않은 것이다
      const first = reload();
      expect(first.policy?.error).toMatch(/확인하지 못해 아직 적용하지 않았습니다/);
      expect(first.privacy.offline).toBe(true);
      expect(first.org.name).not.toBe('심은 기관');
      // 뒤에서 실제 PowerShell 로 본 판정(이 임시 파일은 일반 사용자가 쓸 수 있어 "나쁨")이 오면 설정이 다시 짜인다
      const deadline = Date.now() + 40_000;
      while (/확인하지 못해/.test(getSettings().policy?.error ?? '') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
      expect(getSettings().policy?.error).toMatch(/소유자가 관리자/);
      expect(getSettings().privacy.offline).toBe(true);
    } finally {
      if (prev.pd === undefined) delete process.env.ProgramData; else process.env.ProgramData = prev.pd;
      if (prev.pol !== undefined) process.env.KORDOC_AI_POLICY = prev.pol;
      rmSync(base, { recursive: true, force: true });
    }
  }, 60_000);

  it('관리자 소유여도 일반 사용자가 고칠 수 있으면 믿지 않는다 (파일의 쓰기 권한, 폴더의 소유자·지우기 권한)', async () => {
    const { machinePolicyTrusted, writableByOthers } = await import('../src/infra/policy.js');
    // %ProgramData% 아래에 관리자가 만든 폴더와 파일의 흔한 권한: 관리자·SYSTEM 모든 권한, 사용자 읽기, 만든 사람 물려주기
    const cleanFile = 'O:BAG:SYD:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;0x1200a9;;;BU)';
    const cleanDir = 'O:BAG:SYD:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIIOID;GA;;;CO)(A;OICIID;0x1200a9;;;BU)(A;CIID;DCLCRPCR;;;BU)';
    expect(writableByOthers(cleanFile)).toBe(false);
    expect(writableByOthers(cleanDir, true)).toBe(false);
    // 사용자에게 모든 권한·고치기 권한이 남은 파일
    expect(writableByOthers('O:BAG:SYD:(A;;FA;;;BA)(A;;FA;;;BU)')).toBe(true);
    expect(writableByOthers('O:BAG:SYD:AI(A;ID;FA;;;BA)(A;ID;0x1301bf;;;AU)')).toBe(true);
    expect(writableByOthers('O:BAG:SYD:(A;;FA;;;BA)(A;;FRFW;;;S-1-5-21-1-2-3-1001)')).toBe(true);
    // 물려주기 전용 항목은 그 파일에는 적용되지 않지만, 폴더에서는 새 파일에 물려준다
    expect(writableByOthers('O:BAG:SYD:(A;;FA;;;BA)(A;OICIIO;FA;;;BU)')).toBe(false);
    expect(writableByOthers('O:BAG:SYD:(A;;FA;;;BA)(A;OICIIO;FA;;;BU)', true)).toBe(true);
    // 조건식 글자 안의 "S:" 를 감사 목록의 시작으로 보고 그 뒤 허용 항목을 놓치지 않는다
    expect(writableByOthers('O:BAG:SYD:(XA;;0x1;;;WD;(@User.x=="S:"))(A;OICI;FA;;;WD)')).toBe(true);
    expect(writableByOthers('O:BAG:SYD:(A;;FA;;;BA)S:(AU;SA;FA;;;WD)')).toBe(false);
    // 권한 목록이 없는 꼴(누구나 모든 권한)과 소문자로 적힌 항목
    expect(writableByOthers('O:BAG:SYD:NO_ACCESS_CONTROL')).toBe(true);
    expect(writableByOthers('O:BAG:SYD:(a;;fa;;;wd)')).toBe(true);
    // 거부 항목·관리자 항목은 위험이 아니다. 권한 목록을 못 읽으면 믿지 않는다
    expect(writableByOthers('O:BAG:SYD:(D;;FA;;;BU)(A;;FA;;;SY)S:(AU;SA;FA;;;WD)')).toBe(false);
    expect(writableByOthers('O:BAG:SY')).toBe(true);

    const make = () => { const f = join(root, `acl-${++n}.json`); writeFileSync(f, '{"version":1}'); return f; };
    const answer = (file: string, dir: string) => (p: string) => (p.endsWith('.json') ? file : dir);
    expect(machinePolicyTrusted(make(), 'win32', answer(cleanFile, cleanDir))).toBe(true);
    expect(machinePolicyTrusted(make(), 'win32', answer('O:BAG:SYD:(A;;FA;;;BA)(A;;FA;;;BU)', cleanDir))).toBe(false);
    // 폴더를 일반 사용자가 만들었으면(소유자) 언제든 권한을 물려줄 수 있다
    expect(machinePolicyTrusted(make(), 'win32', answer(cleanFile, 'O:S-1-5-21-1-2-3-1001G:BUD:AI(A;OICIID;FA;;;BA)'))).toBe(false);
    expect(machinePolicyTrusted(make(), 'win32', answer(cleanFile, 'O:BAG:SYD:(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;BU)'))).toBe(false);
  });

  it('윈도 기본 도구는 윈도 폴더의 절대 경로로 띄운다 (작업 폴더에 놓인 같은 이름 파일이 실행되지 않게)', async () => {
    const { winTool } = await import('../src/infra/win-tools.js');
    expect(winTool('powershell', 'win32', { SystemRoot: 'C:\\Windows' })).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(winTool('explorer', 'win32', {})).toBe('C:\\Windows\\explorer.exe');
    expect(winTool('powershell', 'darwin', {})).toBe('powershell');
    // SystemRoot 를 사용자가 바꿔도 기본 자리에 윈도가 있으면 그 자리로, 없을 때만 환경 변수 자리로
    expect(winTool('powershell', 'win32', { SystemRoot: 'C:\\Users\\me\\fake' }, () => true)).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(winTool('powershell', 'win32', { SystemRoot: 'D:\\Windows' }, () => false)).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });

  it('사용자 환경 변수 ProgramData 를 바꿔도 기본 자리의 기관 정책을 먼저 본다 (setx 하나로 정책이 안 읽히던 것)', () => {
    expect(policyCandidates({ ProgramData: 'C:\\Users\\me\\x' }, 'win32', 'C:\\Program Files\\KorDoc AI\\node\\node.exe'))
      .toEqual(['C:\\ProgramData\\KorDoc AI\\policy.json', 'C:\\Users\\me\\x\\KorDoc AI\\policy.json', 'C:\\Program Files\\KorDoc AI\\policy.json']);
    // 기본 자리와 같으면 한 번만
    expect(policyCandidates({ ProgramData: 'c:\\programdata' }, 'win32', 'C:\\x\\node.exe')).toEqual(['C:\\ProgramData\\KorDoc AI\\policy.json']);
  });
});

describe('v1 이관과 깨진 설정 파일', () => {
  it('깨진 settings.json 을 치운 적이 있으면 v1 설정을 다시 옮기지 않는다 (옛 Gemini 키로 외부 AI 가 켜지지 않게)', () => {
    const before = process.env.APPDATA;
    const appdata = mkdtempSync(join(tmpdir(), 'kordoc-v1-broken-'));
    mkdirSync(join(appdata, 'com.kordoc-ai.app', 'config'), { recursive: true });
    writeFileSync(join(appdata, 'com.kordoc-ai.app', 'config', 'settings.yaml'), 'gemini:\n  api_key: OLDKEY\n');
    process.env.APPDATA = appdata;
    const dir = process.env.KORDOC_AI_DATA_DIR!;
    const user = join(dir, 'settings.json');
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(user, '{ "ai": { "provider": "embedded" ');
      reload(); // 깨진 파일은 옆으로 치우고 기본값으로
      const s = reload(); // 다음 실행: settings.json 없음
      expect(s.ai.provider).not.toBe('gemini');
    } finally {
      if (before === undefined) delete process.env.APPDATA; else process.env.APPDATA = before;
      for (const n of readdirSync(dir)) if (n.startsWith('settings.json.broken-')) unlinkSync(join(dir, n));
    }
  });
});

describe('믿지 못한 기계 정책의 조이는 값', () => {
  it('뒤 자리 정책이 이겨도 앞 기계 정책의 폐쇄망 고정과 다시 확인 표지는 남는다', async () => {
    const { withSkipped } = await import('../src/infra/policy.js');
    const win = { source: 'C:\Program Files\KorDoc AI\policy.json', defaults: {}, locked: { ai: { provider: 'openai' } }, lockedPaths: ['ai.provider'] };
    const machine = { source: 'C:\ProgramData\KorDoc AI\policy.json', defaults: {}, locked: { privacy: { offline: true }, ai: { allow_subscription: false } }, lockedPaths: ['privacy.offline', 'ai.allow_subscription'], error: '확인 못 함', unverified: true };
    const r = withSkipped(win, [machine]);
    expect(r.locked).toEqual({ ai: { provider: 'openai', allow_subscription: false }, privacy: { offline: true } });
    expect(r.lockedPaths.sort()).toEqual(['ai.allow_subscription', 'ai.provider', 'privacy.offline']);
    expect(r.unverified).toBe(true);
    expect(r.error).toBeUndefined();
    expect(withSkipped(win, [])).toBe(win);
  });
});

describe('설정 파일의 엉뚱한 값', () => {
  it('묶음 자리에 null·글자가 와도 기본값으로 읽고, 저장 요청의 null 도 버린다 (설정 화면이 열리지 않던 것)', async () => {
    const dir = process.env.KORDOC_AI_DATA_DIR!;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ai: { openai: null, provider: 'openai' }, privacy: 'x' }));
    const s = reload();
    expect(s.ai.provider).toBe('openai');
    expect(typeof s.ai.openai).toBe('object');
    expect(typeof s.privacy).toBe('object');
    const after = await updateSettings({ ai: { openai: null } as never });
    expect(typeof after.ai.openai).toBe('object');
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf-8')).ai.openai).not.toBeNull();
  });
});

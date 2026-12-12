/** 63차 설정·정책: AI 시간 상한 범위(M13), 정해진 값 목록(M14), 효과 기준 시간·기록의 이상한 값(L7) */

import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSettings, reload, updateSettings } from '../src/infra/config.js';

const root = mkdtempSync(join(tmpdir(), 'kordoc-r63-set-'));
let n = 0;
let data = '';
let policyPath = '';
beforeEach(() => {
  n += 1;
  data = join(root, `data-${n}`);
  policyPath = join(root, `policy-${n}.json`);
  mkdirSync(data, { recursive: true });
  process.env.KORDOC_AI_DATA_DIR = data;
  process.env.KORDOC_AI_POLICY = policyPath;
});
afterAll(() => {
  delete process.env.KORDOC_AI_POLICY;
  rmSync(root, { recursive: true, force: true });
});
const writeUser = (u: unknown) => writeFileSync(join(data, 'settings.json'), JSON.stringify(u));
const writePolicy = (p: string | object) => writeFileSync(policyPath, typeof p === 'string' ? p : JSON.stringify(p));

describe('M13 ai.timeout_ms 범위', () => {
  it.each([0, -1, 1e10, 2.5, 99])('settings.json 의 %s 는 기본값(180000)으로', (v) => {
    writeUser({ ai: { timeout_ms: v } });
    reload();
    expect(getSettings().ai.timeout_ms).toBe(180_000);
  });

  it('범위 안의 값은 그대로', () => {
    writeUser({ ai: { timeout_ms: 600_000 } });
    reload();
    expect(getSettings().ai.timeout_ms).toBe(600_000);
  });

  it('정책 locked 0 은 받지 않고 고정도 하지 않으며 까닭을 알린다', () => {
    writePolicy({ version: 1, locked: { ai: { timeout_ms: 0 } } });
    writeUser({});
    reload();
    const s = getSettings();
    expect(s.ai.timeout_ms).toBe(180_000);
    expect(s.policy?.locked).not.toContain('ai.timeout_ms');
    expect(s.policy?.problems?.join('\n')).toMatch(/locked\.ai\.timeout_ms: 0\.1초~60분/);
  });

  it('화면이 범위 밖 값을 저장해도 굳히지 않는다', async () => {
    writeUser({});
    reload();
    const s = await updateSettings({ ai: { timeout_ms: 0 } }, { byUser: true });
    expect(s.ai.timeout_ms).toBe(180_000);
  });
});

describe('M14 정해진 값 목록', () => {
  it('정책의 대소문자 틀린 공급자는 맞춰 받는다', () => {
    writePolicy({ version: 1, locked: { ai: { provider: 'Embedded' }, convert: { ocr: ' OFF ' } } });
    writeUser({});
    reload();
    const s = getSettings();
    expect(s.ai.provider).toBe('embedded');
    expect(s.convert.ocr).toBe('off');
    expect(s.policy?.locked).toContain('ai.provider');
    expect(s.policy?.problems).toBeUndefined();
  });

  it('모르는 값은 정책 오류로 알린다. 보안과 상관없는 칸은 고정하지 않고, 공급자는 AI 끔으로 고정한다(63차 남은 것)', () => {
    writePolicy({ version: 1, locked: { ai: { provider: 'embeded' }, general: { log_level: 'loud' } } });
    writeUser({ ai: { provider: 'openai' }, general: { log_level: 'debug' } });
    reload();
    const s = getSettings();
    expect(s.general.log_level).toBe('debug');
    expect(s.policy?.locked).not.toContain('general.log_level');
    expect(s.ai.provider).toBe('none');
    expect(s.policy?.locked).toContain('ai.provider');
    const p = s.policy?.problems?.join('\n') ?? '';
    expect(p).toMatch(/locked\.ai\.provider: 모르는 값 "embeded"/);
    expect(p).toMatch(/locked\.general\.log_level/);
  });

  it('settings.json 의 모르는 공급자는 기본값(none), 대소문자는 맞춘다', () => {
    writeUser({ ai: { provider: 'GEMINI' } });
    reload();
    expect(getSettings().ai.provider).toBe('gemini');
    writeUser({ ai: { provider: 'chatgpt' } });
    reload();
    expect(getSettings().ai.provider).toBe('none');
  });
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('M16 읽을 수 없는 settings.json', () => {
  it('권한 000 이면 깨짐처럼 알리고 폐쇄망 모드는 켜며, 파일은 옮기거나 덮어쓰지 않는다. 다시 읽히면 안내가 사라진다', async () => {
    const p = join(data, 'settings.json');
    const original = JSON.stringify({ version: 2, org: { name: '가온시' }, privacy: { offline: false } });
    writeFileSync(p, original);
    chmodSync(p, 0o000);
    try {
      reload();
      const s = getSettings();
      expect(s.broken).toMatchObject({ file: p, unreadable: true, offline: true });
      expect(s.privacy.offline).toBe(true);
      await expect(updateSettings({ org: { dept: '총무과' } }, { byUser: true })).rejects.toThrow(/읽을 수 없어 저장하지 않았습니다/);
      expect(readdirSync(data)).toEqual(['settings.json']);
    } finally {
      chmodSync(p, 0o600);
    }
    expect(readFileSync(p, 'utf-8')).toBe(original);
    reload();
    expect(getSettings().broken).toBeUndefined();
    expect(getSettings().org.name).toBe('가온시');
  });
});

describe('L8 설정 값 크기 상한', () => {
  it('아주 긴 글·아주 긴 목록은 기본값으로, 모르는 구획은 화면에 보내지 않는다(파일에는 남긴다)', async () => {
    writeUser({
      version: 2,
      org: { name: '가온시', approval_line: Array.from({ length: 20000 }, (_, i) => `직위${i}`), address: '가'.repeat(2 * 1024 * 1024) },
      junk: { list: Array.from({ length: 200000 }, (_, i) => i) },
    });
    reload();
    const s = getSettings() as unknown as Record<string, unknown> & ReturnType<typeof getSettings>;
    expect(s.org.name).toBe('가온시');
    expect(s.org.approval_line).toEqual([]);
    expect(s.org.address).toBe('');
    expect(s.junk).toBeUndefined();
    expect(JSON.stringify(s).length).toBeLessThan(20_000);
    // 다른 칸을 저장해도 모르는 구획은 파일에 그대로
    await updateSettings({ org: { dept: '총무과' } }, { byUser: true });
    expect(JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8')).junk.list.length).toBe(200000);
  });
});

describe('L9 기관이 고정한 법제처 아이디', () => {
  it('화면으로 가는 설정에서 가리고, 사용자가 넣은 자기 아이디는 그대로 둔다', async () => {
    const { maskSecrets } = await import('../src/infra/config.js');
    writePolicy({ version: 1, locked: { law: { oc: 'gaon-shared-oc' } } });
    writeUser({});
    reload();
    expect(getSettings().law.oc).toBe('gaon-shared-oc');
    expect(maskSecrets(getSettings()).law.oc).toBe('****');
    writePolicy({ version: 1 });
    writeUser({ law: { oc: 'hong' } });
    reload();
    expect(maskSecrets(getSettings()).law.oc).toBe('hong');
  });
});

describe('L7 효과 기준 시간', () => {
  it('음수·소수·아주 큰 기준 시간은 버리고 기본 가정치로 (설정·정책 모두)', async () => {
    writeUser({ impact: { baselines: { convert: -30, lint: 1e300, fill: 2.5, draft: 45 } } });
    writePolicy('{ "version": 1, "locked": { "impact": { "baselines": { "ocr": 1e999, "compare": 30 } } } }');
    reload();
    const s = getSettings();
    expect(s.impact.baselines).toEqual({ draft: 45, compare: 30 });
    expect(s.policy?.problems?.join('\n')).toMatch(/locked\.impact\.baselines\.ocr: 0~1440분/);
    const { usageReport } = await import('../src/infra/usage.js');
    const r = usageReport('all');
    for (const i of r.items) expect(Number.isInteger(i.baseline_min) && i.baseline_min >= 0).toBe(true);
  });

  it('효과 기록의 음수·소수·1e308 건수와 "2025-13" 같은 달은 버린다', async () => {
    writeUser({});
    reload();
    const month = new Date().toISOString().slice(0, 7);
    writeFileSync(join(data, 'usage.json'), JSON.stringify({ version: 1, since: `${month}-01T00:00:00.000Z`, months: {
      [month]: { draft: -3, fill: 2.5, ocr: 1e308, lint: 3 },
      '2025-13': { redact: 7 },
    } }));
    const usage = await import('../src/infra/usage.js');
    // 효과 화면은 볼 때마다 파일의 지금 기록을 읽는다
    const r = usage.usageReport('all');
    const count = (k: string) => r.items.find((i) => i.key === k)?.count;
    expect(count('lint')).toBe(3);
    expect(count('draft')).toBe(0);
    expect(count('fill')).toBe(0);
    expect(count('ocr')).toBe(0);
    expect(count('redact')).toBe(0);
    expect(Number.isFinite(r.total_saved_min)).toBe(true);
  });
});

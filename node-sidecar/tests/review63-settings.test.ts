/** 63차 설정·정책: AI 시간 상한 범위(M13), 정해진 값 목록(M14), 효과 기준 시간·기록의 이상한 값(L7) */

import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  it.each([0, -1, 1e10, 2.5, 4999])('settings.json 의 %s 는 기본값(180000)으로', (v) => {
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
    expect(s.policy?.problems?.join('\n')).toMatch(/locked\.ai\.timeout_ms: 5초~60분/);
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

  it('모르는 값은 고정하지 않고 정책 오류로 알린다', () => {
    writePolicy({ version: 1, locked: { ai: { provider: 'embeded' }, general: { log_level: 'loud' } } });
    writeUser({ ai: { provider: 'openai' } });
    reload();
    const s = getSettings();
    // 잠기지 않아 이 PC 의 값이 그대로 (화면 칸도 잠기지 않는다)
    expect(s.ai.provider).toBe('openai');
    expect(s.policy?.locked).not.toContain('ai.provider');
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


/** 63차 남은 것: 기관 배포 설정이 고정(locked)한 값이 틀리면 그 칸을 버려 풀어 주던 것.
 *  외부 AI 를 막으려던 정책에서 철자 하나 틀리면(provider "embeded", offline "true") 사용자가 외부 AI 를 고를 수 있었다.
 *  이제 AI 연결·폐쇄망 모드·구독 계정 연결·보내기 전 가리기는 가장 조이는 값으로 고정하고, 안내는 "설정에서 고르세요"가 아니라 담당자에게 */

import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSettings, reload } from '../src/infra/config.js';
import { getProvider } from '../src/infra/llm/index.js';
import { aiStatus } from '../src/core/ai/status.js';

const root = mkdtempSync(join(tmpdir(), 'kordoc-r63b-pol-'));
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
const setup = (policy: object, user: object = {}) => {
  writeFileSync(policyPath, JSON.stringify({ version: 1, ...policy }));
  writeFileSync(join(data, 'settings.json'), JSON.stringify(user));
  reload();
  return getSettings();
};
const providerError = () => { try { getProvider(); return ''; } catch (e) { return (e as Error).message; } };

describe('고정한 값이 틀리면 가장 조이는 값으로', () => {
  it('모르는 공급자는 AI 끔(none)으로 고정하고 사용자가 고른 외부 AI 를 쓰지 않는다', () => {
    const s = setup({ locked: { ai: { provider: 'embeded' } } }, { ai: { provider: 'gemini', gemini: { api_key: 'k' } } });
    expect(s.ai.provider).toBe('none');
    expect(s.policy?.locked).toContain('ai.provider');
    expect(s.policy?.failsafe).toEqual(['ai.provider']);
    expect(s.policy?.problems?.join('\n')).toMatch(/locked\.ai\.provider: 모르는 값 "embeded".*가장 조이는 값\(AI 끔\)으로 고정함/);
    const msg = providerError();
    expect(msg).toMatch(/기관 배포 설정이 정한 AI 연결 값이 잘못되어 AI를 끈 상태로 두었습니다/);
    expect(msg).toMatch(/정보화 담당자/);
    expect(msg).not.toMatch(/설정 › AI 연결에서/);
    expect(aiStatus().error).toBe(msg);
  });

  it.each([
    ['공급자가 글자가 아님', { ai: { provider: 3 } }, 'ai.provider', 'none'],
    ['공급자가 null', { ai: { provider: null } }, 'ai.provider', 'none'],
    ['폐쇄망 모드가 글자 "true"', { privacy: { offline: 'true' } }, 'privacy.offline', true],
    ['구독 계정 허용이 "no"', { ai: { allow_subscription: 'no' } }, 'ai.allow_subscription', false],
    ['보내기 전 가리기가 0', { ai: { redact_before_cloud: 0 } }, 'ai.redact_before_cloud', true],
  ])('%s', (_, locked, path, value) => {
    const s = setup({ locked }, { privacy: { offline: false }, ai: { allow_subscription: true, redact_before_cloud: false, provider: 'openai' } });
    const [section, key] = path.split('.');
    expect((s as unknown as Record<string, Record<string, unknown>>)[section][key]).toBe(value);
    expect(s.policy?.locked).toContain(path);
    expect(s.policy?.failsafe).toContain(path);
  });

  it('대소문자만 다른 값은 지금처럼 맞춰 받고 오류가 아니다', () => {
    const s = setup({ locked: { ai: { provider: ' Gemini ' } } });
    expect(s.ai.provider).toBe('gemini');
    expect(s.policy?.failsafe).toBeUndefined();
    expect(s.policy?.problems).toBeUndefined();
  });

  it('기본값(defaults)의 틀린 공급자는 고정하지 않는다 (사용자가 고를 수 있는 칸)', () => {
    const s = setup({ defaults: { ai: { provider: 'embeded' } } }, { ai: { provider: 'openai' } });
    expect(s.ai.provider).toBe('openai');
    expect(s.policy?.locked).not.toContain('ai.provider');
    expect(s.policy?.failsafe).toBeUndefined();
  });

  it('보안과 상관없는 칸(시간 상한·글자 읽기)은 예전처럼 버리고 고정하지 않는다', () => {
    const s = setup({ locked: { ai: { timeout_ms: 0 }, convert: { ocr: 'maybe' } } }, { convert: { ocr: 'off' } });
    expect(s.ai.timeout_ms).toBe(180_000);
    expect(s.convert.ocr).toBe('off');
    expect(s.policy?.locked).toEqual([]);
    expect(s.policy?.failsafe).toBeUndefined();
  });
});

describe('기관이 AI 연결을 고정했을 때의 안내', () => {
  it('기관이 일부러 AI 를 꺼 두었으면 담당자에게 문의하라고 한다', () => {
    setup({ locked: { ai: { provider: 'none' } } });
    expect(providerError()).toBe('기관 배포 설정이 AI 연결을 꺼 두었습니다. AI가 필요하면 정보화 담당자에게 문의하세요.');
  });

  it('구독 계정으로 고정하면서 구독 계정 연결 값이 틀리면(막음으로 고정) 다른 AI 를 고르라고 하지 않는다', () => {
    setup({ locked: { ai: { provider: 'codex', allow_subscription: 'yes' } } });
    const msg = providerError();
    expect(msg).toMatch(/구독 계정 연결 값이 잘못되어/);
    expect(msg).toMatch(/이 PC에서는 다른 AI를 고를 수 없습니다/);
    expect(msg).not.toMatch(/설정 › AI 연결에서/);
  });

  it('외부 AI 로 고정했는데 폐쇄망 모드(틀린 값으로 켬)면 담당자 안내', () => {
    setup({ locked: { ai: { provider: 'gemini', gemini: { api_key: 'k' } }, privacy: { offline: 1 } } });
    const msg = providerError();
    expect(msg).toMatch(/기관 배포 설정이 AI 연결을 외부 AI로 고정했습니다/);
    expect(msg).toMatch(/정보화 담당자/);
  });

  it('잠기지 않았으면 예전 안내 그대로', () => {
    setup({ locked: { general: { log_level: 'warn' } } });
    expect(providerError()).toBe('AI가 아직 연결되지 않았습니다. 설정 › AI 연결에서 내장 모델이나 AI 서버를 고르세요.');
    expect(aiStatus().error).toBe(providerError());
  });
});

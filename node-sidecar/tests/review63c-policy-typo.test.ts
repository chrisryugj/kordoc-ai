/** 63차 남은 것: 기관 배포 설정의 고정(locked) 아래 키 이름 철자가 틀리면("provder") 그 키를 말없이 버려 보안 칸이 풀렸다.
 *  locked.ai 가 { } 묶음이 아닐 때도 통째로 버려 AI 고정이 풀렸다.
 *  이제 보안 칸 네 개(AI 연결·폐쇄망 모드·구독 계정 연결·보내기 전 가리기)와 철자가 가까우면(편집 거리 2 이내) 그 칸으로 보고
 *  가장 조이는 값으로 고정하고, 그 밖의 모르는 키는 정책 오류로 설정 화면에 알린다 */

import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSettings, reload } from '../src/infra/config.js';
import { getProvider } from '../src/infra/llm/index.js';
import { editDistance } from '../src/infra/policy.js';

const root = mkdtempSync(join(tmpdir(), 'kordoc-r63c-pol-'));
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
const loose = { privacy: { offline: false }, ai: { allow_subscription: true, redact_before_cloud: false, provider: 'gemini', gemini: { api_key: 'k' } } };
const value = (s: object, path: string) => {
  const [section, key] = path.split('.');
  return (s as Record<string, Record<string, unknown>>)[section][key];
};

describe('고정 아래 키 철자가 보안 칸과 가까우면 그 칸으로 보고 가장 조이는 값으로', () => {
  it.each([
    ['공급자 철자(provder)', { ai: { provder: 'gemini' } }, 'ai.provider', 'none', 'locked.ai.provder'],
    ['공급자 글자 바뀜(provdier)', { ai: { provdier: 'openai' } }, 'ai.provider', 'none', 'locked.ai.provdier'],
    ['폐쇄망 모드 철자(ofline)', { privacy: { ofline: false } }, 'privacy.offline', true, 'locked.privacy.ofline'],
    ['구독 계정 철자(allow_subscripton)', { ai: { allow_subscripton: true } }, 'ai.allow_subscription', false, 'locked.ai.allow_subscripton'],
    ['보내기 전 가리기 철자(redact_before_clod)', { ai: { redact_before_clod: false } }, 'ai.redact_before_cloud', true, 'locked.ai.redact_before_clod'],
    ['구획 이름 철자(privcy.offline)', { privcy: { offline: false } }, 'privacy.offline', true, 'locked.privcy'],
    ['구획을 빼먹음(offline)', { offline: false }, 'privacy.offline', true, 'locked.offline'],
    ['대문자(Provider)', { ai: { Provider: 'gemini' } }, 'ai.provider', 'none', 'locked.ai.Provider'],
  ])('%s', (_, locked, path, want, problem) => {
    const s = setup({ locked }, loose);
    expect(value(s, path)).toBe(want);
    expect(s.policy?.locked).toContain(path);
    expect(s.policy?.failsafe).toEqual([path]);
    const text = s.policy?.problems?.join('\n') ?? '';
    expect(text).toContain(`${problem}: 없는 항목`);
    expect(text).toContain(`"${path}"`);
    expect(text).toMatch(/가장 조이는 값\(.+\)으로 고정함/);
  });

  it('철자 틀린 공급자 키면 AI 를 부를 때 담당자 안내를 낸다', () => {
    setup({ locked: { ai: { provder: 'gemini' } } }, loose);
    let msg = '';
    try { getProvider(); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/기관 배포 설정이 정한 AI 연결 값이 잘못되어 AI를 끈 상태로 두었습니다/);
  });

  it('바른 키와 철자 틀린 키가 함께 있으면 조이는 값이 이긴다', () => {
    const s = setup({ locked: { ai: { provider: 'gemini', provdr: 'openai' } } }, loose);
    expect(s.ai.provider).toBe('none');
    expect(s.policy?.failsafe).toEqual(['ai.provider']);
  });

  it('철자 틀린 키 둘이 같은 칸이면 그 칸은 한 번만 적는다', () => {
    const s = setup({ locked: { ai: { provder: 'x', providr: 'y' } } }, loose);
    expect(s.policy?.failsafe).toEqual(['ai.provider']);
    expect(s.policy?.locked.filter((p) => p === 'ai.provider')).toHaveLength(1);
  });

  it('기본값(defaults) 쪽 철자 틀림은 고정하지 않는다 (사용자가 고를 수 있는 칸)', () => {
    const s = setup({ defaults: { ai: { provder: 'openai' } } }, loose);
    expect(s.ai.provider).toBe('gemini');
    expect(s.policy?.failsafe).toBeUndefined();
    expect(s.policy?.problems?.join('\n')).toContain('defaults.ai.provder: 없는 항목');
  });
});

describe('locked 의 구획이 { } 묶음이 아니면', () => {
  it.each([
    ['글자', 'none'],
    ['목록', ['gemini']],
    ['참거짓', true],
    ['null', null],
  ])('locked.ai 가 %s 이면 AI 끔으로 고정한다', (_, ai) => {
    const s = setup({ locked: { ai } }, loose);
    expect(s.ai.provider).toBe('none');
    expect(s.policy?.locked).toContain('ai.provider');
    expect(s.policy?.failsafe).toEqual(['ai.provider']);
    expect(s.policy?.problems?.join('\n')).toMatch(/locked\.ai: \{ \} 묶음이 아님.*가장 조이는 값\(AI 끔\)으로 고정함/);
  });

  it('locked.privacy 가 묶음이 아니면 폐쇄망 모드 켬으로 고정한다', () => {
    const s = setup({ locked: { privacy: 'on' } }, loose);
    expect(s.privacy.offline).toBe(true);
    expect(s.policy?.failsafe).toEqual(['privacy.offline']);
  });
});

describe('보안 칸과 먼 모르는 키', () => {
  it('고정하지 않고 정책 오류(철자 확인)로 알린다', () => {
    const s = setup({ locked: { ai: { colour: 'blue' }, convert: { speed: 3 } } }, loose);
    expect(s.ai.provider).toBe('gemini');
    expect(s.policy?.failsafe).toBeUndefined();
    const text = s.policy?.problems?.join('\n') ?? '';
    expect(text).toContain('locked.ai.colour: 없는 항목(철자를 확인하세요)');
    expect(text).toContain('locked.convert.speed: 없는 항목(철자를 확인하세요)');
  });

  it('바른 고정값은 그대로 받고 오류가 없다', () => {
    const s = setup({ locked: { ai: { provider: 'openai' }, privacy: { offline: false } } }, loose);
    expect(s.ai.provider).toBe('openai');
    expect(s.policy?.problems).toBeUndefined();
  });
});

describe('편집 거리', () => {
  it.each([
    ['provider', 'provider', 0],
    ['provder', 'provider', 1],
    ['provdier', 'provider', 1],
    ['Provider', 'provider', 0],
    ['offline', 'privacy.offline', 8],
    ['ai.provder', 'ai.provider', 1],
    ['', 'ai', 2],
  ])('%s ~ %s = %d', (a, b, d) => {
    expect(editDistance(a, b)).toBe(d);
  });
});

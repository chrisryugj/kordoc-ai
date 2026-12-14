/** 64차: 기관 배포 설정 맨 위 "locked" 이름 자체의 철자·대소문자가 틀리거나 묶음이 아니면 고정이 하나도 걸리지 않았다
 *  (63차는 locked 아래 키 철자만 가장 조이는 값으로 받았다). 사용자 settings.json 의 느슨한 값이 그대로 쓰였다.
 *  → 편집 거리 2 안의 맨 위 키·묶음이 아닌 locked 는 FAILSAFE 네 칸을 모두 가장 조이는 값으로 */

import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSettings, reload } from '../src/infra/config.js';

const root = mkdtempSync(join(tmpdir(), 'kordoc-r64-pol-'));
let n = 0;
let data = '';
let policyPath = '';
const saved = process.env.KORDOC_AI_POLICY;
beforeEach(() => {
  n += 1;
  data = join(root, `data-${n}`);
  policyPath = join(root, `policy-${n}.json`);
  mkdirSync(data, { recursive: true });
  process.env.KORDOC_AI_DATA_DIR = data;
  process.env.KORDOC_AI_POLICY = policyPath;
});
afterAll(() => {
  if (saved === undefined) delete process.env.KORDOC_AI_POLICY; else process.env.KORDOC_AI_POLICY = saved;
  rmSync(root, { recursive: true, force: true });
});
const setup = (policy: object, user: object) => {
  writeFileSync(policyPath, JSON.stringify({ version: 1, ...policy }));
  writeFileSync(join(data, 'settings.json'), JSON.stringify(user));
  reload();
  return getSettings();
};
const loose = { privacy: { offline: false }, ai: { provider: 'gemini', gemini: { api_key: 'k' }, allow_subscription: true, redact_before_cloud: false } };

describe('맨 위 locked 이름이 틀린 기관 배포 설정', () => {
  it.each([
    ['철자(lockd)', { lockd: { ai: { provider: 'none' }, privacy: { offline: true } } }],
    ['대문자(Locked)', { Locked: { ai: { provider: 'none' }, privacy: { offline: true } } }],
    ['두 글자 틀림(lokced)', { lokced: { ai: { provider: 'openai' } } }],
    ['묶음 아님', { locked: 'ai.provider=none' }],
  ])('%s: 보안 칸 네 개가 모두 조여진다', (_name, policy) => {
    const s = setup(policy, loose);
    expect({ provider: s.ai.provider, offline: s.privacy.offline, sub: s.ai.allow_subscription, redact: s.ai.redact_before_cloud })
      .toEqual({ provider: 'none', offline: true, sub: false, redact: true });
    const p = s.policy!;
    expect([...(p.failsafe ?? [])].sort()).toEqual(['ai.allow_subscription', 'ai.provider', 'ai.redact_before_cloud', 'privacy.offline']);
    expect(p.problems?.join('\n')).toContain('가장 조이는 값');
  });

  it('W5 같은 꼴: 저장 위치를 Windows 확장 길이 경로(\\\\?\\C:\\)로 고정해도 네트워크 경로로 버리지 않는다, \\\\?\\UNC\\ 는 버린다', async () => {
    const { loadPolicy } = await import('../src/infra/policy.js');
    // Windows 경로는 Windows 에서만 절대 경로다 (65차: 절대 경로가 아닌 저장 위치는 뺀다)
    const { platform } = process;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      writeFileSync(policyPath, JSON.stringify({ version: 1, locked: { convert: { output_dir: '\\\\?\\D:\\결과' } } }));
      expect(loadPolicy({ convert: { output_dir: '' } })!.locked).toEqual({ convert: { output_dir: '\\\\?\\D:\\결과' } });
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
    writeFileSync(policyPath, JSON.stringify({ version: 1, locked: { convert: { output_dir: '\\\\?\\UNC\\nas01\\결과' } } }));
    expect(loadPolicy({ convert: { output_dir: '' } })!.locked).toEqual({});
  });

  it('locked 와 먼 이름(notes)은 그냥 없는 항목: 조이지 않는다', () => {
    const s = setup({ notes: '메모' }, loose);
    expect(s.privacy.offline).toBe(false);
    expect(s.policy!.failsafe).toBeUndefined();
  });
});

/** 설정 파일 API 키 암호화 — Windows 앱이 넘기는 KORDOC_SECRET_KEY 가 있으면 enc:v1 로 쓰고, 없으면 평문(0600) */

import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { reload, updateSettings, getSettings } from '../src/infra/config.js';
import { resetSecretKey, seal, unseal } from '../src/infra/secret-box.js';
import { tempDir } from './tmp-dirs.js';

const KEY = randomBytes(32).toString('base64');
let dir: string;
const file = () => readFileSync(join(dir, 'settings.json'), 'utf8');
const useKey = (k?: string) => {
  if (k) process.env.KORDOC_SECRET_KEY = k; else delete process.env.KORDOC_SECRET_KEY;
  resetSecretKey();
};
/** 읽을 때 하는 저장이 끝날 때까지(3초까지). 저장은 디스크에 내린 뒤 바꿔 넣어서, 시험을 한꺼번에 돌리면 50ms 를 넘기도 한다 */
const until = async (ok: () => boolean, ms = 3000) => {
  const t = Date.now();
  while (!ok() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 20));
};
const has = (p: string, s: string) => existsSync(p) && readFileSync(p, 'utf8').includes(s);

beforeEach(() => {
  dir = tempDir('kordoc-ai-secret-');
  process.env.KORDOC_AI_DATA_DIR = dir;
});

describe('secret-box', () => {
  it('키가 있으면 settings.json 에 암호문, 읽으면 평문', async () => {
    useKey(KEY);
    reload();
    await updateSettings({ ai: { gemini: { api_key: 'AIza-secret-123' } } }); // gitleaks:allow (시험용 가짜 키)
    expect(file()).not.toContain('AIza-secret-123');
    expect(file()).toContain('enc:v1:');
    reload();
    expect(getSettings().ai.gemini.api_key).toBe('AIza-secret-123');
    // 키는 환경 변수에서 지워 자식 프로그램에 넘어가지 않는다
    expect(process.env.KORDOC_SECRET_KEY).toBeUndefined();
  });

  it('법제처 아이디도 파일에는 암호문, 읽으면 평문 (남의 아이디로 법제처 사용량을 쓸 수 있다)', async () => {
    useKey(KEY);
    reload();
    await updateSettings({ law: { oc: 'gaon-law' } });
    expect(file()).not.toContain('gaon-law');
    reload();
    expect(getSettings().law.oc).toBe('gaon-law');
  });

  it('v1 설정에서 옮긴 Gemini 키는 새 설정에 암호화해 쓴 뒤 옛 YAML 에서 지운다 (평문 사본이 남던 것)', async () => {
    const before = process.env.APPDATA;
    const appdata = tempDir('kordoc-v1-scrub-');
    const yaml = join(appdata, 'com.kordoc-ai.app', 'config', 'settings.yaml');
    mkdirSync(join(appdata, 'com.kordoc-ai.app', 'config'), { recursive: true });
    writeFileSync(yaml, 'gemini:\n  api_key: OLD-V1-KEY\nconvert:\n  output_dir: /tmp/out\n');
    process.env.APPDATA = appdata;
    try {
      useKey(KEY);
      reload();
      await until(() => existsSync(join(dir, 'settings.json')) && !has(yaml, 'OLD-V1-KEY'));
      expect(getSettings().ai.gemini.api_key).toBe('OLD-V1-KEY');
      expect(file()).not.toContain('OLD-V1-KEY');
      expect(readFileSync(yaml, 'utf8')).not.toContain('OLD-V1-KEY');
      expect(readFileSync(yaml, 'utf8')).toContain('output_dir');
    } finally {
      if (before === undefined) delete process.env.APPDATA; else process.env.APPDATA = before;
    }
  });

  it('예전 평문 키는 읽을 때 한 번 다시 써서 암호화', async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ version: 2, ai: { anthropic: { api_key: 'sk-ant-old' } } }));
    useKey(KEY);
    reload();
    await until(() => !has(join(dir, 'settings.json'), 'sk-ant-old'));
    expect(getSettings().ai.anthropic.api_key).toBe('sk-ant-old');
    expect(file()).not.toContain('sk-ant-old');
  });

  it('키가 바뀌어 못 풀면 빈 칸으로 쓰되 파일의 암호문은 지우지 않는다', async () => {
    useKey(KEY);
    reload();
    await updateSettings({ ai: { openai: { api_key: 'org-key' } } });
    const sealed = JSON.parse(file()).ai.openai.api_key as string;
    useKey(randomBytes(32).toString('base64'));
    reload();
    expect(getSettings().ai.openai.api_key).toBe('');
    await updateSettings({ org: { dept: '총무과' } });
    expect(JSON.parse(file()).ai.openai.api_key).toBe(sealed);
  });

  it('키가 없으면 평문 그대로 (macOS·개발)', async () => {
    useKey();
    reload();
    await updateSettings({ ai: { local: { api_key: 'local-key' } } });
    expect(JSON.parse(file()).ai.local.api_key).toBe('local-key');
    expect(seal('x')).toBe('x');
    expect(unseal('enc:v1:AAAA')).toBeNull();
  });
});

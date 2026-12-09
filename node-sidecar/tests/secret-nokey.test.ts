/** 암호화해 둔 PC 에서 이번 실행에 키를 못 받았으면(자격 증명 관리자를 잠깐 못 읽음) 새 비밀 값을 평문으로 쓰지 않는다 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'kordoc-secret-'));
process.env.KORDOC_AI_DATA_DIR = dir;

describe('비밀 값 저장', () => {
  it('파일에 암호문이 있는데 키가 없으면 새 키 저장을 거절하고 파일의 암호문은 그대로 둔다', async () => {
    process.env.KORDOC_SECRET_KEY = randomBytes(32).toString('base64');
    const box = await import('../src/infra/secret-box.js');
    const cfg = await import('../src/infra/config.js');
    box.resetSecretKey();
    cfg.reload();
    await cfg.updateSettings({ ai: { anthropic: { api_key: 'sk-ant-api03-FIRSTKEY' } } });
    const stored = () => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf-8')).ai.anthropic.api_key as string;
    const first = stored();
    expect(first.startsWith('enc:v1:')).toBe(true);

    delete process.env.KORDOC_SECRET_KEY;
    box.resetSecretKey();
    cfg.reload();
    await expect(cfg.updateSettings({ ai: { anthropic: { api_key: 'sk-ant-api03-SECONDKEY' } } })).rejects.toThrow(/암호 키를 읽지 못해/);
    expect(stored()).toBe(first);
    // 다른 설정은 그대로 저장된다
    await cfg.updateSettings({ general: { theme: 'dark' } });
    expect(stored()).toBe(first);
  });
});

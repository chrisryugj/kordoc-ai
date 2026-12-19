/** 66차: 기관 기본값(defaults)에 든 기관 서버 키가, 화면에서 주소를 바꿨다 기관 주소로 되돌리면 다시 쓰이지 않았다.
 *  떠날 때 비운 키(빈 칸)가 사용자 값으로 남아 기관 키를 계속 가렸다(사용자는 기관 키를 몰라 되살릴 길이 없다) */
import { expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = mkdtempSync(join(tmpdir(), 'kordoc-r66-orgkey-'));
process.env.KORDOC_AI_DATA_DIR = join(root, 'data');
process.env.KORDOC_AI_POLICY = join(root, 'policy.json');
mkdirSync(join(root, 'data'), { recursive: true });
const ORG = 'http://10.10.1.20:8000/v1';
writeFileSync(process.env.KORDOC_AI_POLICY, JSON.stringify({ version: 1, defaults: { ai: { provider: 'openai', openai: { base_url: ORG, api_key: 'ORG-SECRET-KEY', model: 'gemma4' } } } }));

const { getSettings, updateSettings, maskSecrets } = await import('../src/infra/config.js');
/** 화면(AiSection 저장)이 보내는 꼴: 구획째, 키 칸은 get_settings 의 가린 값 */
const uiSave = (patch: Record<string, unknown>) => {
  const shown = maskSecrets(getSettings()).ai.openai;
  return updateSettings({ ai: { provider: 'openai', openai: { ...shown, ...patch } } }, { byUser: true });
};

it('다른 주소로 가면 기관 키를 보내지 않고, 기관 주소로 돌아오면 기관 키를 다시 쓴다', async () => {
  expect(getSettings().ai.openai.api_key).toBe('ORG-SECRET-KEY');
  await uiSave({ base_url: 'http://127.0.0.1:11434/v1' });
  expect(getSettings().ai.openai.api_key).toBe('');
  await uiSave({ base_url: ORG });
  expect(getSettings().ai.openai.base_url).toBe(ORG);
  expect(getSettings().ai.openai.api_key).toBe('ORG-SECRET-KEY');
  const file = JSON.parse(readFileSync(join(root, 'data', 'settings.json'), 'utf-8'));
  expect(file.ai.openai.api_key).toBeUndefined();
});

it('같은 주소에서 키 지우기를 누른 것은 그대로 둔다', async () => {
  await uiSave({ api_key: '' });
  expect(getSettings().ai.openai.api_key).toBe('');
});

it('기관 주소로 돌아오며 새 키를 넣으면 그 키를 쓴다', async () => {
  await uiSave({ base_url: 'http://127.0.0.1:11434/v1' });
  await uiSave({ base_url: ORG, api_key: 'MY-NEW-KEY' });
  expect(getSettings().ai.openai.api_key).toBe('MY-NEW-KEY');
});

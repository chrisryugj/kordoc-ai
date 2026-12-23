/** 97차 k29: 문서 대화의 질문·칸 채우기의 지시와 메모는 줄이지 않고 그대로 보내는데, 모델이 한 번에 읽는 길이를 넘어도 보내서
 *  서버가 맥락 초과(400)로 거절했다. 화면에는 "문서가 … 깁니다. 문서를 나눠 넣거나 쪽 범위를 줄이고" 가 떴다(문서는 짧다).
 *  초안은 지시가 길면 보내기 전에 "지시·메모가 너무 깁니다" 로 알린다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeOpenAi, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { chatWithDocs } from '../src/core/ai/chat.js';
import { suggestFill } from '../src/core/ai/fill.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r97-k29-longq-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;
const doc = join(dir, 'short.md');
// 약 1만 8천 자: 8K 모델이 한 번에 읽는 길이(약 7천 자)를 넘는다
const LONG = '이 내용이 문서에 있는지 확인해 주세요. 민원 처리 절차와 예산 집행 기준입니다. '.repeat(400);

let fake: FakeServer;
beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b) => (b.response_format ? '{"제목": "안내"}' : '문서에서 찾지 못했습니다.'), ollama: { contextLength: 8192 } });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
  writeFileSync(doc, '# 편람\n\n승인 금액은 1,000원입니다.');
});
afterAll(async () => { await fake.close(); });

describe('97차 k29: 창을 넘는 질문·메모는 보내기 전에 할 일을 알린다', () => {
  it('문서 대화: 질문이 너무 길다고 알린다', async () => {
    const n = fake.chats().length;
    await expect(chatWithDocs({ paths: [doc], question: LONG }, signal())).rejects.toThrow(/질문이 너무 깁니다\(18,\d{3}자\).*줄이거나.*파일로 저장해 문서로/);
    expect(fake.chats().length).toBe(n);
  });

  it('칸 채우기: 지시·메모가 너무 길다고 알린다', async () => {
    const n = fake.chats().length;
    await expect(suggestFill({ fields: ['제목'], references: [doc], note: LONG }, signal())).rejects.toThrow(/지시·메모가 너무 깁니다\(18,\d{3}자\).*줄여 쓰거나.*참고 문서로/);
    expect(fake.chats().length).toBe(n);
  });

  it('보통 길이의 질문·메모는 종전대로 보낸다', async () => {
    const r = await chatWithDocs({ paths: [doc], question: '승인 금액은 얼마인가?' }, signal());
    expect(r.answer).toMatch(/찾지 못했/);
    const f = await suggestFill({ fields: ['제목'], references: [doc], note: '안내 공문' }, signal());
    expect(f.values['제목']).toBe('안내');
  });
});

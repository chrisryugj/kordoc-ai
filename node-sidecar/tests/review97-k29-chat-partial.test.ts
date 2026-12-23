/** 97차 k29: 문서 대화(ai_chat)는 문서가 모델이 한 번에 읽는 길이보다 길면 질문과 가까운 조각만 읽는데, 결과에 그 표시가 없었다.
 *  읽지 않은 뒤쪽 장에 답이 있어도 "문서에서 찾지 못했습니다" 만 떠서, 문서 전체에 없는 것으로 읽혔다.
 *  요약·초안·칸 채우기는 일부만 읽었다고 알린다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeOpenAi, lastUser, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { chatWithDocs } from '../src/core/ai/chat.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r97-k29-chat-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;

let fake: FakeServer;
beforeAll(async () => {
  // 8K 내부 모델: 한 번에 읽는 길이가 짧다
  fake = await startFakeOpenAi({ reply: () => '문서에서 찾지 못했습니다.', ollama: { contextLength: 8192 } });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

const chapter = (i: number) => `## 제${i}장\n\n${'이 장은 일반 행정 절차를 설명합니다. '.repeat(30)}\n\n제${i}장의 승인 금액은 ${i * 1000}원입니다.`;

describe('97차 k29: 문서 대화가 문서를 일부만 읽었으면 결과에 표시한다', () => {
  it('긴 문서: 질문과 가까운 조각만 보냈으면 partial', async () => {
    const f = join(dir, 'long.md');
    writeFileSync(f, `# 편람\n\n${Array.from({ length: 40 }, (_, i) => chapter(i + 1)).join('\n\n')}`);
    const r = await chatWithDocs({ paths: [f], question: '담당 부서의 전화번호는?' }, signal());
    const sent = lastUser(fake.chats().at(-1)!);
    expect(sent).not.toContain('제40장의 승인 금액'); // 실제로 일부만 갔다
    expect(r.answer).toMatch(/찾지 못했/);
    expect(r.partial).toBe(true);
  });

  it('다 읽은 짧은 문서에는 표시가 없다', async () => {
    const f = join(dir, 'short.md');
    writeFileSync(f, `# 편람\n\n${chapter(1)}`);
    const r = await chatWithDocs({ paths: [f], question: '담당 부서의 전화번호는?' }, signal());
    expect(r.partial).toBeUndefined();
  });
});

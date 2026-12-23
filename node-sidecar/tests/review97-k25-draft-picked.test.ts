/** 97차 k25: 참고 문서가 모델이 한 번에 읽는 길이보다 길면 초안은 지시와 가까운 조각만 골라 읽는데, 그 사실을 알리지 않았다.
 *  한 장 보고·회의록·회신(줄여 읽기)과 칸 채우기는 "일부만 읽었다" 고 알리지만, 보통 초안(종류 없음·민원 답변·보도자료)은
 *  고른 조각만 읽고도 알림이 없어 문서 전체를 읽고 쓴 초안처럼 보였다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeOpenAi, lastUser, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
  sendReplace: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { draftDocument } from '../src/core/ai/draft.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r97-k25-picked-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;

let fake: FakeServer;
beforeAll(async () => {
  // 8K 내부 모델: 한 번에 읽는 길이가 짧다
  fake = await startFakeOpenAi({ reply: () => '# 안내\n\n1. 편람에 따라 안내합니다.  끝.', ollama: { contextLength: 8192 } });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

const chapter = (i: number) => `## 제${i}장\n\n${'이 장은 일반 행정 절차를 설명합니다. '.repeat(30)}\n\n제${i}장의 승인 금액은 ${i * 1000}원입니다.`;
type Draft = { markdown: string; note?: string };

describe('97차 k25: 참고 문서를 골라 읽은 초안은 그렇게 알린다', () => {
  it('긴 참고 문서: 일부 조각만 보냈으면 알림에 적는다', async () => {
    const f = join(dir, 'long.md');
    writeFileSync(f, `# 편람\n\n${Array.from({ length: 40 }, (_, i) => chapter(i + 1)).join('\n\n')}`);
    const r = await draftDocument({ instruction: '편람 내용을 안내하는 공문', preset: '기안문', references: [f] }, signal()) as Draft;
    const sent = lastUser(fake.chats().at(-1)!);
    expect(sent).not.toContain('제40장의 승인 금액'); // 실제로 일부만 갔다
    expect(r.note ?? '').toMatch(/가까운 부분만 읽고/);
  });

  it('다 읽은 짧은 참고 문서에는 알림이 없다', async () => {
    const f = join(dir, 'short.md');
    writeFileSync(f, `# 편람\n\n${chapter(1)}`);
    const r = await draftDocument({ instruction: '편람 내용을 안내하는 공문', preset: '기안문', references: [f] }, signal()) as Draft;
    expect(r.note).toBeUndefined();
  });
});

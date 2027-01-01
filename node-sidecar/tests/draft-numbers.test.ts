/** 초안에 지시·참고 문서에 없는 숫자가 있으면 알린다 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeOpenAi, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {}, sendToken: () => {}, sendReplace: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { draftDocument } from '../src/core/ai/draft.js';
import { numbersNotIn } from '../src/core/ai/verify.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-draft-numbers-');
process.env.KORDOC_AI_DATA_DIR = dir;
let fake: FakeServer;
let answer = '';
beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: () => answer });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

describe('초안의 숫자 대조', () => {
  it('꼴만 바꿔 쓴 같은 값은 있는 것으로 본다', () => {
    const src = '행사는 10월 13일 오후 2시, 예산 1,200만원, 참가 120명, 문의 02-450-1234';
    expect(numbersNotIn('일시: 2026. 10. 13. 14:00\\~\n예산: 12,000,000원\n인원: 120명(02-450-1234)', [src, '2026. 9. 1.'])).toEqual([]);
  });

  it('없는 금액·비율·날짜·전화만 적힌 그대로 모은다 (항목 번호·조문·연도·한 자리 수는 뺀다)', () => {
    expect(numbersNotIn('12. 추진 근거: 조례 제15조제2항\n2027년 3개 사업에 5천만 원을 쓰고 만족도 85%, 2027. 3. 2. 시작, 문의 02-123-4567', ['사업 계획'])).toEqual(['02-123-4567', '2027. 3. 2.', '5천만 원', '85%']);
  });

  it('초안 결과의 알림에 적는다', async () => {
    const f = join(dir, '자료.md');
    writeFileSync(f, '# 자료\n\n참가자는 120명이다.');
    const draft = (text: string) => { answer = text; return draftDocument({ instruction: '결과 보고', preset: '보고서', references: [f] }, new AbortController().signal) as Promise<{ note?: string }>; };
    expect((await draft('# 결과 보고\n\n- 참가자 120명, 만족도 92%')).note).toContain('지시나 참고 문서에 없는 숫자가 있습니다(92%)');
    expect((await draft('# 결과 보고\n\n- 참가자 120명')).note).toBeUndefined();
  });
});

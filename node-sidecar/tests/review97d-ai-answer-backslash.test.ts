/** 4회차: AI 답의 칸 값을 마크다운 이스케이프로 한 번 더 풀어 경로·정규식의 역슬래시가 빠지던 것.
 *  칸 채우기·표로 뽑기는 모델이 덧붙이는 이스케이프("1\."·"\~"·"\*")를 걷으려고 답을 문서 글과 같은 규칙으로 풀었다.
 *  문서의 "\\서버\총무과" 를 모델이 그대로 답하면 "\서버\총무과" 가 칸과 엑셀에 들어갔다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeOpenAi, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { unescapeAnswer } from '../src/core/ai/docs.js';
import { suggestFill } from '../src/core/ai/fill.js';
import { extractTable } from '../src/core/ai/extract.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-ai-answer-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;
const R = String.raw;

let fake: FakeServer;
let reply: (b: ChatBody, n: number) => string = () => '{}';

beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b, n) => reply(b, n) });
  await updateSettings({
    ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } },
    privacy: { offline: false },
    convert: { output_dir: '' },
  });
  writeFileSync(join(dir, '안내.md'), R`# 자료 제출 안내` + '\n\n' + R`- 공유 폴더: \\서버\총무과\계획` + '\n' + R`- 파일: C:\_work\(최종).hwp` + '\n- 시간: 10:00~17:00\n');
});
afterAll(async () => { await fake.close(); });

// [모델 답, 칸에 들어갈 글]
const LITERAL: Array<[string, string]> = [
  [R`\\서버\총무과\계획`, R`\\서버\총무과\계획`],
  [R`C:\_work\(최종).hwp`, R`C:\_work\(최종).hwp`],
  [R`공유 폴더(\\서버\총무과)에 올립니다.`, R`공유 폴더(\\서버\총무과)에 올립니다.`],
  [R`판 번호는 \d+\.\d+ 꼴`, R`판 번호는 \d+\.\d+ 꼴`],
  [R`D:\자료\*.hwp`, R`D:\자료\*.hwp`],
];
const ADDED: Array<[string, string]> = [
  [R`1\. 자료는 10:00\~17:00 사이에 \*반드시\* 올립니다.`, '1. 자료는 10:00~17:00 사이에 *반드시* 올립니다.'],
  [R`file\_name\_v2.hwp \(최종\)`, 'file_name_v2.hwp (최종)'],
  [R`R\&D 과제 \[붙임\] \<참고\>`, 'R&D 과제 [붙임] <참고>'],
  [R`1\. 경로는 \\서버\총무과 입니다\.`, R`1. 경로는 \\서버\총무과 입니다.`],
];

describe('AI 답의 칸 값: 덧붙은 이스케이프만 걷는다', () => {
  it.each(LITERAL)('경로·정규식의 역슬래시는 그대로: %s', (got, want) => {
    expect(unescapeAnswer(got)).toBe(want);
  });

  it.each(ADDED)('모델이 덧붙인 이스케이프는 걷는다: %s', (got, want) => {
    expect(unescapeAnswer(got)).toBe(want);
  });

  it('칸 채우기: 공유 폴더·파일 경로가 문서에 적힌 그대로 들어간다', async () => {
    reply = () => JSON.stringify({ 공유폴더: R`\\서버\총무과\계획`, 파일: R`C:\_work\(최종).hwp`, 본문: R`1\. 자료는 10:00\~17:00 사이에 올립니다.` });
    const r = await suggestFill({ fields: ['공유폴더', '파일', '본문'], references: [join(dir, '안내.md')], instruction: '자료 제출 안내' }, signal());
    expect(r.values).toEqual({ 공유폴더: R`\\서버\총무과\계획`, 파일: R`C:\_work\(최종).hwp`, 본문: '1. 자료는 10:00~17:00 사이에 올립니다.' });
  });

  it('표로 뽑기: 공유 폴더·파일 경로가 문서에 적힌 그대로 들어간다', async () => {
    reply = () => JSON.stringify({ 공유폴더: R`\\서버\총무과\계획`, 자리: R`C:\_work\(최종).hwp`, 시간: R`10:00\~17:00` });
    const r = await extractTable({ paths: [join(dir, '안내.md')], columns: ['공유폴더', '자리', '시간'], output_path: join(dir, '뽑기.xlsx') }, signal());
    expect(r.rows).toEqual([{ 파일: '안내.md', 공유폴더: R`\\서버\총무과\계획`, 자리: R`C:\_work\(최종).hwp`, 시간: '10:00~17:00' }]);
  });
});

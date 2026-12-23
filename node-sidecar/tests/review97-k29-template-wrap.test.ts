/** 97차 k29: 서식대로 새로 쓰기(ai_template_write)가 답을 감싼 글을 cleanOutput 으로만 걷어
 *  "네, 작성해 드리겠습니다."·울타리 줄·"도움이 되셨길 바랍니다." 가 새 문서의 문단이 되고 견본의 제목이 그대로 남았다.
 *  견본에 있는 맺음 줄("수정이 필요하면 말씀해 주세요.")은 거꾸로 꼬리말로 보아 지웠다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { startFakeOpenAi, lastUser, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { writeFromTemplate } from '../src/core/ai/template-write.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r97-k29-tpl-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;

let fake: FakeServer;
let reply: (b: ChatBody, n: number) => string = () => '';

beforeAll(async () => {
  // 8K 내부 모델: 한 번에 읽는 길이가 짧다
  fake = await startFakeOpenAi({ reply: (b, n) => reply(b, n), ollama: { contextLength: 8192 } });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

const ab = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const SAMPLE = '# 가온천 산책로 정비 계획\n\n## 추진 배경\n\n□ 산책로 노후 민원 32건(2025년)\n\n## 추진 계획\n\n□ 노면 정비 1.2km\n';
async function sample(): Promise<{ path: string; skeleton: string }> {
  const path = join(dir, '견본.hwpx');
  writeFileSync(path, Buffer.from(await markdownToHwpx(SAMPLE, { gongmun: { preset: '개조식' } })));
  const p = await parse(ab(readFileSync(path)), { layoutTables: 'keep' });
  return { path, skeleton: p.success ? p.markdown : '' };
}
const written = (sk: string) => sk
  .replace('가온천 산책로 정비 계획', '경로당 냉방기 교체 계획')
  .replace('산책로 노후 민원 32건(2025년)', '경로당 냉방기 고장 민원이 늘고 있음')
  .replace('노면 정비 1.2km', '냉방기 교체 ○○대');
const textOf = async (path: string) => ((await parse(ab(readFileSync(path)))) as { markdown?: string }).markdown ?? '';

describe('97차 k29: 서식대로 새로 쓰기 답을 감싼 글은 문서에 넣지 않는다', () => {
  it.each([
    ['머리 인사 + 울타리 + 맺음 인사', (md: string) => `네, 견본 서식대로 작성해 드리겠습니다.\n\n\`\`\`markdown\n${md}\n\`\`\`\n\n도움이 되셨길 바랍니다.`],
    ['머리 인사 + 맺음 인사', (md: string) => `네, 작성해 드리겠습니다.\n\n${md}\n\n수정이 필요하시면 언제든지 말씀해 주세요.`],
  ])('%s', async (_name, wrap) => {
    const { path, skeleton } = await sample();
    reply = () => wrap(written(skeleton).trim());
    const r = await writeFromTemplate({ path, instruction: '경로당 냉방기 교체 계획', output_path: join(dir, 'c.hwpx') }, signal());
    const md = await textOf(r.output_path);
    expect(md).toContain('경로당 냉방기 교체 계획');
    expect(md).toContain('냉방기 교체 ○○대');
    expect(md).not.toMatch(/작성해 드리겠습니다|```|도움이 되셨길|말씀해 주세요/);
    expect(r.skipped.join('\n')).not.toMatch(/작성해 드리겠습니다|도움이 되셨길|말씀해 주세요/);
  });

  it('견본에 있는 줄은 걷지 않는다 (맺음 인사 꼴이어도 서식의 글이다)', async () => {
    const path = join(dir, '견본2.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx('# 민원 답변\n\n귀하의 민원에 답변드립니다.\n\n수정이 필요하면 말씀해 주세요.\n', {})));
    const p = await parse(ab(readFileSync(path)), { layoutTables: 'keep' });
    const sk = p.success ? p.markdown : '';
    reply = () => sk.replace('귀하의 민원에 답변드립니다.', '귀하의 도로 보수 민원에 답변드립니다.');
    const r = await writeFromTemplate({ path, instruction: '도로 보수 민원 답변', output_path: join(dir, 'd.hwpx') }, signal());
    const md = await textOf(r.output_path);
    expect(md).toContain('도로 보수 민원에 답변드립니다');
    expect(md).toContain('수정이 필요하면 말씀해 주세요.');
  });
});

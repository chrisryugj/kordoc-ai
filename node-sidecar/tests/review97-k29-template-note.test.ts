/** 97차 k29: 서식대로 새로 쓰기(ai_template_write)가 참고 문서를 일부만 읽고도(지시와 가까운 조각만 고름)
 *  결과에 알리지 않아 문서 전체를 읽고 쓴 것처럼 보였다. 초안(ai_draft)은 같은 referenceText 의 picked·partial 을 알린다 */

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

const dir = tempDir('kordoc-r97-k29-tplnote-');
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

describe('97차 k29: 서식대로 새로 쓰기가 참고 문서를 일부만 읽었으면 알린다', () => {
  const chapter = (i: number) => `## 제${i}장\n\n${'이 장은 일반 행정 절차를 설명합니다. '.repeat(30)}\n\n제${i}장의 승인 금액은 ${i * 1000}원입니다.`;

  it('긴 참고 문서: 지시와 가까운 조각만 보냈으면 note 에 적는다', async () => {
    const { path, skeleton } = await sample();
    const ref = join(dir, 'long.md');
    writeFileSync(ref, `# 편람\n\n${Array.from({ length: 40 }, (_, i) => chapter(i + 1)).join('\n\n')}`);
    let seen = '';
    reply = (b) => { seen = lastUser(b); return written(skeleton); };
    const r = await writeFromTemplate({ path, instruction: '경로당 냉방기 교체 계획', references: [ref], output_path: join(dir, 'a.hwpx') }, signal());
    expect(seen).toContain('[참고 문서]');
    expect(seen).not.toContain('제40장의 승인 금액'); // 실제로 일부만 갔다
    expect(r.note ?? '').toMatch(/참고 문서가 길어 지시와 가까운 부분만 읽고 썼습니다/);
  });

  it('다 읽은 짧은 참고 문서에는 알림이 없다', async () => {
    const { path, skeleton } = await sample();
    const ref = join(dir, 'short.md');
    writeFileSync(ref, `# 편람\n\n${chapter(1)}`);
    reply = () => written(skeleton);
    const r = await writeFromTemplate({ path, instruction: '경로당 냉방기 교체 계획', references: [ref], output_path: join(dir, 'b.hwpx') }, signal());
    expect(r.note).toBeUndefined();
  });
});

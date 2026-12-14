/** 65차 리뷰: AI 가 칸 값으로 객체·배열을 주면 엑셀·서식에 "[object Object]" 가 들어가거나 빈 줄이 되는데 성공으로 알렸다 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import JSZip from 'jszip';
import init, { HwpDocument } from '@rhwp/core';
import { startFakeOpenAi, lastUser, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { extractTable } from '../src/core/ai/extract.js';
import { runWorkTool } from '../src/core/agent-tools/index.js';
import { templateFields, templateFill } from '../src/core/template/index.js';
import * as ops from '../studio-plugin/kordoc-ai-ops.mjs';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-ai-r65-cells-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;
const A = join(dir, '계약현황.md');
const B = join(dir, '행사.md');
const columns = ['사업명', '금액', '담당'];

let fake: FakeServer;
/** 계약현황.md 에 줄 답 (행사.md 는 늘 제대로 된 답) */
let answer: unknown;

beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(createRequire(import.meta.url).resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
  fake = await startFakeOpenAi({ reply: (b) => JSON.stringify(lastUser(b).includes('행사.md') ? { 사업명: '체육대회', 금액: 1500000, 담당: ['총무과', '체육과'] } : answer) });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false }, convert: { output_dir: dir } });
  writeFileSync(A, '# 계약 현황\n\n- 청사 도색 12,000,000원 (총무과)\n- 승강기 점검 3,000,000원 (시설과)');
  writeFileSync(B, '# 체육대회 계획\n\n- 예산 1,500,000원\n- 담당: 총무과, 체육과');
});
afterAll(async () => { await fake.close(); });

const extract = () => extractTable({ paths: [A, B], columns, output_path: join(dir, '뽑기.csv') }, signal());

describe('항목 뽑기 (ai_extract)', () => {
  it('객체 값은 빈칸으로 두고 어느 문서의 어느 항목인지 알린다. 글·숫자·그 배열은 값으로 쓴다', async () => {
    answer = { 사업명: '청사 도색', 금액: { 값: 12000000, 단위: '원' }, 담당: [{ 부서: '총무과' }, { 부서: '시설과' }] };
    const r = await extract();
    expect(r.rows).toEqual([
      { 파일: '계약현황.md', 사업명: '청사 도색', 금액: '', 담당: '' },
      { 파일: '행사.md', 사업명: '체육대회', 금액: '1500000', 담당: '총무과, 체육과' },
    ]);
    expect(r.blanked).toEqual([{ path: A, columns: ['금액', '담당'] }]);
    expect(readFileSync(r.output_path, 'utf-8')).not.toContain('[object');
  });

  it('건마다 하나씩 배열로 답하면 빈 줄을 저장하지 않고 그 문서를 실패로 알린다 (한 건짜리 배열은 그 한 건)', async () => {
    answer = [{ 사업명: '청사 도색', 금액: '12,000,000원', 담당: '총무과' }, { 사업명: '승강기 점검', 금액: '3,000,000원', 담당: '시설과' }];
    const r = await extract();
    expect(r.rows.map((x) => x.파일)).toEqual(['행사.md']);
    expect(r.failed).toEqual([{ path: A, ok: false, error: expect.stringMatching(/2건.*직접/) }]);
    answer = [{ 사업명: '청사 도색', 금액: '12,000,000원', 담당: '총무과' }];
    expect((await extract()).rows[0]).toEqual({ 파일: '계약현황.md', 사업명: '청사 도색', 금액: '12,000,000원', 담당: '총무과' });
  });

  it.each([['null', null], ['글', '없음'], ['다른 이름표', { 계약: [{ 사업명: '청사 도색' }] }], ['모두 객체', { 사업명: {}, 금액: {}, 담당: {} }]])('꼴이 다른 답(%s)은 할 일을 적은 한국어로 실패를 알린다', async (_n, v) => {
    answer = v;
    const r = await extract();
    expect(r.rows).toHaveLength(1);
    expect(r.failed[0].error).toMatch(/다시 시도하거나/);
    expect(r.failed[0].error).not.toMatch(/Cannot read|undefined/);
  });

  it('항목이 문서에 없다는 답(빈 글·null 값)은 종전대로 빈칸 한 줄이다', async () => {
    answer = { 사업명: '', 금액: null, 담당: '' };
    const r = await extract();
    expect(r.rows[0]).toEqual({ 파일: '계약현황.md', 사업명: '', 금액: '', 담당: '' });
    expect(r.failed).toEqual([]);
    expect(r.blanked).toBeUndefined();
  });
});

describe('서식 채우기 도구 (fill_form)', () => {
  const FORM = join(__dirname, '..', 'samples', '3-민원서류_정보공개 청구서.hwpx');
  let seq = 0;
  const fill = async (values: Record<string, unknown>) => {
    const run = vi.fn((p: { path: string; values: Record<string, string> }) => templateFill({ ...p, output_path: join(dir, `채움${seq++}.hwpx`) }));
    const r = await runWorkTool('fill_form', { path: FORM, values }, (async (_m: string, p: never) => run(p)) as never);
    return { r, run };
  };

  it('객체·참거짓 값이 하나라도 있으면 파일을 만들지 않고 어느 칸인지 알린다', async () => {
    const [a, b, c] = (await templateFields({ path: FORM })).fields.map((f) => f.name);
    const { r, run } = await fill({ [a]: { 성명: '홍가상', 연락처: '02-450-1234' }, [b]: [{ 값: '가' }], [c]: '가온시' });
    expect(r.isError).toBe(true);
    expect(r.output).toContain(a);
    expect(r.output).toContain(b);
    expect(r.output).not.toContain(`"${c}"`);
    expect(run).not.toHaveBeenCalled();
    // 네모 칸(□방문)은 참거짓으로 주기 쉽다: 어떻게 적어야 하는지 알려 준다 (종전엔 true 가 ☑ 로 들어갔다)
    const yes = await fill({ [a]: true });
    expect(yes.r.isError).toBe(true);
    expect(yes.r.output).toContain('"☑"');
  });

  it('글·숫자·빈 값은 종전대로 채운다', async () => {
    const [a, b, c] = (await templateFields({ path: FORM })).fields.map((f) => f.name);
    const { r } = await fill({ [a]: '홍가상', [b]: 2026, [c]: null });
    expect(r.isError).toBeUndefined();
    const xml = await (await JSZip.loadAsync(readFileSync(r.files![0]))).file('Contents/section0.xml')!.async('string');
    expect(xml).toContain('홍가상');
    expect(xml).toContain('2026');
    expect(xml).not.toContain('[object');
  });
});

describe('편집기 AI 표 넣기 (insert_table)', () => {
  it('칸 값이 객체면 넣지 않고 거절한다', () => {
    const doc = HwpDocument.createEmpty();
    doc.createBlankDocument();
    doc.insertText(0, 0, 0, '제목');
    expect(() => ops.insertTable(doc, { after: '0.0', rows: [['항목', '금액'], ['인건비', { 값: 100 }]] })).toThrow(/글이나 숫자/);
    expect(doc.getParagraphCount(0)).toBe(1);
  });
});

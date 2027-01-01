/** 바뀐 값 맞추기: 여러 문서에 되풀이되는 값을 찾아 새 값으로 고친 사본을 만든다 (원본은 그대로) */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as CFB from 'cfb';
import { markdownToHwpx, parse } from 'kordoc';
import { tempDir } from './tmp-dirs.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/infra/progress.js')>()), sendProgress: () => {} }));

import { updateSettings } from '../src/infra/config.js';
import { valuesReplace, valuesScan } from '../src/core/values/index.js';

const dir = tempDir('kordoc-values-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;
const at = (n: string) => join(dir, n);
const textOf = async (p: string) => {
  const r = await parse(readFileSync(p), { layoutTables: 'keep' });
  if (!r.success) throw new Error(r.error);
  return r.markdown;
};
const [plan, notice, budget, memo, sheet] = ['계획.hwpx', '안내문.hwpx', '예산.hwpx', '메모.txt', '명단.csv'].map(at);

beforeAll(async () => {
  // 사본은 원본 옆(임시 폴더)에
  await updateSettings({ convert: { output_dir: '' } });
  const make = async (p: string, md: string) => writeFileSync(p, Buffer.from(await markdownToHwpx(md)));
  await make(plan, '# 주민 설명회 계획\n\n일시: 2027. 3. 13.(토) 14:00\n\n장소: 구청 대회의실\n\n| 구분 | 일시 | 장소 |\n| --- | --- | --- |\n| 설명회 | 3. 13.(토) 14:00 | 구청 대회의실 |\n| 접수 | 2027. 3. 2.(화)까지 | 누리집 |\n');
  await make(notice, '# 안내문\n\n오는 2027년 3월 13일(토요일) 오후 2시에 구청 대회의실로 오세요.\n\n지난 설명회는 2026. 3. 13.(금)에 열렸습니다.\n');
  await make(budget, '# 예산\n\n총사업비는 금1,200,000원(금일백이십만원)이다.\n\n| 항목 | 금액(원) |\n| --- | --- |\n| 대관료 | 200,000원 |\n| 인쇄비 | 1,000,000원 |\n| 합계 | 1,200,000원 |\n');
  writeFileSync(memo, '설명회 3월 13일 오후 2시\r\n구청대회의실 예약함\r\n');
  writeFileSync(sheet, '이름,날짜\n가,2027-03-13\n');
});

describe('여러 문서에 함께 나오는 값', () => {
  it('표기가 달라도 한 값으로 묶고 문서 수가 많은 것부터', async () => {
    const r = await valuesScan({ paths: [plan, notice, sheet] }, signal());
    expect(r.failed).toBe(0);
    expect(r.values[0]).toEqual({ value: '2027. 3. 13.(토)', kind: 'date', docs: 3, count: 4 });
    expect(r.values[1]).toEqual({ value: '14:00', kind: 'time', docs: 2, count: 3 });
    expect(r.values.map((v) => v.value)).not.toContain('2026. 3. 13.(금)');
  });
  it('문서가 하나면 그 문서의 값을 모두', async () => {
    const r = await valuesScan({ paths: [plan] }, signal());
    expect(r.values.map((v) => v.value)).toContain('2027. 3. 2.(화)');
  });
});

describe('새 값으로 맞추기', () => {
  const changes = [{ from: '2027. 3. 13.', to: '2027. 3. 16.' }, { from: '14:00', to: '10:30' }, { from: '구청 대회의실', to: '구민회관 강당' }];

  it('바뀔 곳만 볼 때는 파일을 만들지 않는다', async () => {
    const { results } = await valuesReplace({ paths: [plan, notice], changes, dry_run: true }, signal());
    expect(results.map((r) => r.found)).toEqual([6, 3]);
    expect(results[0].hits.map((h) => `${h.before}→${h.after}`)).toEqual(['2027. 3. 13.(토)→2027. 3. 16.(화)', '14:00→10:30', '구청 대회의실→구민회관 강당', '3. 13.(토)→3. 16.(화)', '14:00→10:30', '구청 대회의실→구민회관 강당']);
    expect(results[0].hits[3].left).toContain('설명회');
    expect(existsSync(at('계획_수정.hwpx'))).toBe(false);
  });

  it('문서마다 그 자리의 표기로 고친 사본을 만들고 원본은 둔다', async () => {
    const before = [plan, notice, memo, sheet].map((p) => readFileSync(p));
    const { results } = await valuesReplace({ paths: [plan, notice, memo, sheet], changes }, signal());
    expect(results[0].output_path).toBe(at('계획_수정.hwpx'));
    expect(results.map((r) => [r.ok, r.replaced, r.warnings])).toEqual([[true, 6, undefined], [true, 3, undefined], [true, 3, undefined], [true, 1, undefined]]);
    const [a, b] = [await textOf(results[0].output_path!), await textOf(results[1].output_path!)];
    expect(a).toContain('2027. 3. 16.(화) 10:30');
    expect(a).toMatch(/설명회.*3\\?\. 16\.\(화\) 10:30.*구민회관 강당/);
    expect(a).toContain('2027. 3. 2.(화)까지');
    expect(b).toContain('2027년 3월 16일(화요일) 오전 10시 30분에 구민회관 강당으로 오세요');
    expect(b).toContain('2026. 3. 13.(금)에');
    expect(readFileSync(results[2].output_path!, 'utf-8')).toBe('설명회 3월 16일 오전 10시 30분\r\n구민회관 강당 예약함\r\n');
    expect(readFileSync(results[3].output_path!, 'utf-8')).toBe('\ufeff이름,날짜\n가,2027-03-16\n');
    expect([plan, notice, memo, sheet].map((p) => readFileSync(p))).toEqual(before);
  });

  it('뺀 자리는 두고, 그 사이 문서가 바뀌었으면 멈춘다', async () => {
    const except = [{ path: plan, at: 3, before: '3. 13.(토)' }];
    const { results } = await valuesReplace({ paths: [plan], changes: changes.slice(0, 1), except: [{ path: plan, at: 1, before: '3. 13.(토)' }] }, signal());
    const t = await textOf(results[0].output_path!);
    expect(t).toContain('2027. 3. 16.(화)');
    expect(t).toMatch(/3\\?\. 13\.\(토\)/);
    const bad = await valuesReplace({ paths: [plan], changes: changes.slice(0, 1), except }, signal());
    expect(bad.results[0]).toMatchObject({ ok: false, error: expect.stringContaining('문서가 바뀌었습니다') });
  });

  it('한글 금액도 같이 바꾸고, 바꾼 뒤 합계가 어긋나면 알린다', async () => {
    const { results } = await valuesReplace({ paths: [budget], changes: [{ from: '120만원', to: '1,500,000원' }] }, signal());
    expect(results[0].replaced).toBe(3);
    expect(await textOf(results[0].output_path!)).toContain('금1,500,000원(금일백오십만원)');
    expect(results[0].warnings?.join()).toMatch(/합계/);
  });

  it('새 낱말의 문장부호를 글자 그대로 적는다', async () => {
    const { results } = await valuesReplace({ paths: [plan], changes: [{ from: '구청 대회의실', to: '별관 *1|2* <강당>' }] }, signal());
    const r = await parse(readFileSync(results[0].output_path!), { layoutTables: 'keep' });
    const cells = r.success ? r.blocks.flatMap((b) => (b.type === 'table' ? b.table!.cells.flat().map((c) => c.text) : [])) : [];
    expect(cells.join('\n')).toContain('별관 *1|2* <강당>');
    expect(results[0].replaced).toBe(2);
  });

  it('옛 값이 없으면 사본을 만들지 않는다', async () => {
    const { results } = await valuesReplace({ paths: [budget], changes }, signal());
    expect(results[0]).toEqual({ path: budget, ok: true, found: 0, hits: [], manual: [] });
  });

  it('배포용 문서는 할 일을 알린다', async () => {
    const cfb = CFB.utils.cfb_new();
    const fh = Buffer.alloc(256);
    fh.write('HWP Document File', 0, 'latin1');
    fh.writeUInt32LE(0x05000300, 32);
    fh.writeUInt32LE(0x04, 36);
    CFB.utils.cfb_add(cfb, '/FileHeader', fh);
    writeFileSync(at('배포용.hwp'), CFB.write(cfb, { type: 'buffer' }) as Buffer);
    const { results } = await valuesReplace({ paths: [at('배포용.hwp'), memo], changes }, signal());
    expect(results[0]).toMatchObject({ ok: false, error: expect.stringMatching(/배포용.*일반 문서로 저장한 뒤/) });
    // 한 문서가 안 돼도 나머지는 만든다
    expect(results[1].replaced).toBe(3);
  });

  it('종류가 다른 값과 없는 날짜는 시작하지 않는다', async () => {
    await expect(valuesReplace({ paths: [plan], changes: [{ from: '3. 13.', to: '14:00' }] }, signal())).rejects.toThrow('같은 종류');
    await expect(valuesReplace({ paths: [plan], changes: [{ from: '3. 13.', to: '2. 30.' }] }, signal())).rejects.toThrow('없는 날짜');
  });
});

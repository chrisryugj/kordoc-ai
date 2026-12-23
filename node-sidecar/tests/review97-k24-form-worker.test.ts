/** 서식 칸 찾기(form_schema): 큰 문서(풀린 XML 30MB~)는 작업자에서 읽는다 (97차 k24)
 *
 *  kordoc parse 를 엔진 스레드에서 바로 불러 2만 행 표 HWPX(1.6MB, XML 66MB)의 칸 찾기가 엔진을 1.7초 멈췄다
 *  (본문 읽기 parseBytes 는 같은 문서를 이미 작업자에서 읽는다). 작업자 길(runJob)은 가짜로 바꿔 불렸는지만 본다 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';

/** 작업자가 읽어 준 것으로 칠 값: 읽지 못한 문서 (부른 쪽이 이 결과를 그대로 썼는지 본다) */
const FROM_WORKER = { success: false, fileType: 'hwpx', error: '작업자가 읽은 결과' };
const runJob = vi.fn((_kind: string, _data: unknown) => ({
  result: Promise.resolve(FROM_WORKER),
  next() {},
  stop() {},
}));
vi.mock('../src/infra/worker.js', () => ({ registerJob: vi.fn(), runJob: (kind: string, data: unknown) => runJob(kind, data), setWorkerEntry: vi.fn() }));

import { formSchema } from '../src/core/fill/index.js';
import { sample } from './doc-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'k24-form-'));

/** 구역 XML 을 빈칸으로 mb 만큼 불린 HWPX (압축하면 몇십 KB) */
async function doc(mb: number): Promise<string> {
  const zip = await JSZip.loadAsync(readFileSync(sample('3-민원서류_정보공개 청구서.hwpx')));
  const x = await zip.file('Contents/section0.xml')!.async('string');
  zip.file('Contents/section0.xml', x + ' '.repeat(mb * 1024 * 1024));
  const path = join(dir, `form-${mb}.hwpx`);
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return path;
}

beforeEach(() => runJob.mockClear());

describe('서식 칸 찾기: 큰 문서는 작업자에서 읽는다', () => {
  it('풀린 XML 이 30MB 넘는 HWPX 는 작업자(parse 잡)가 읽은 결과를 쓴다 (서식 그대로 읽는 옵션도 넘긴다)', async () => {
    const r = await formSchema({ input_path: await doc(31) });
    expect(runJob).toHaveBeenCalledTimes(1);
    expect(runJob.mock.calls[0][0]).toBe('parse');
    expect((runJob.mock.calls[0][1] as { opts: Record<string, unknown> }).opts).toMatchObject({ layoutTables: 'keep', keepTrailingEmptyCols: true });
    expect(r).toMatchObject({ success: false, error: '작업자가 읽은 결과' });
  }, 60_000);

  it('보통 크기 서식은 그대로 엔진 스레드에서 읽어 칸을 찾는다', async () => {
    const r = await formSchema({ input_path: await doc(0) });
    expect(runJob).not.toHaveBeenCalled();
    expect(r.success).toBe(true);
    expect(r.fields.length).toBeGreaterThan(0);
  }, 60_000);
});

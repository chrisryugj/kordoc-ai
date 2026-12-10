/** 57차 리뷰 L1(엔진): 양식 채우기 미리보기(form_fill dry_run)는 시작할 때만 멈춤을 봐서, 화면이 새 값으로 앞 미리보기를 멈춰도
 *  채우기·다시 읽기(두 번 파싱)를 끝까지 하고 그 뒤 일(저장)을 밀었다. 채운 뒤·쓰기 전에도 본다 */

import { describe, it, expect } from 'vitest';
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { formFill } from '../src/core/fill/index.js';
import { progressSink } from '../src/infra/progress.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r57-fillabort-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });
const tpl = join(dir, '청구서.hwpx');
copyFileSync(join(__dirname, '..', 'samples', '3-민원서류_정보공개 청구서.hwpx'), tpl);

/** 값을 채우기 시작할 때 멈춘다 (화면이 새 미리보기를 부른 때) */
function runAbortingWhileFilling(params: Parameters<typeof formFill>[0]) {
  const ac = new AbortController();
  const onProgress = (d: { message?: string }) => { if (d.message?.includes('값을 채우는 중')) ac.abort(); };
  return progressSink.run(onProgress, () => formFill(params, ac.signal));
}

describe('form_fill: 도는 중에 멈추면 거기서 끝낸다', () => {
  it('미리보기(dry_run)는 다시 읽기 전에 멈춘다', async () => {
    await expect(runAbortingWhileFilling({ input_path: tpl, values: { 성명: '가온이' }, dry_run: true })).rejects.toThrow(/abort/i);
  }, 60_000);

  it('저장은 결과 파일을 만들기 전에 멈춘다', async () => {
    const out = join(dir, 'out');
    mkdirSync(out);
    await expect(runAbortingWhileFilling({ input_path: tpl, values: { 성명: '가온이' }, output_path: join(out, '청구서_채움.hwpx') })).rejects.toThrow(/abort/i);
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);
});

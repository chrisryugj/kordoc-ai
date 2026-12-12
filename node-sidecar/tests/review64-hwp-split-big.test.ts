/** 64차 리뷰 W6: 한글 나누기의 HWP 만 큰 문서 검사 없이 rhwp 로 HWPX 로 바꿨다(합치기·미리보기·PDF 만들기는 쪽 수를 먼저 잰다).
 *  쪽 재기·바꾸기는 가짜로 바꿔, 큰 문서면 바꾸기 전에 한국어로 거절하는지 본다 */

import { describe, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

const w = vi.hoisted(() => ({ pages: null as number | null, converted: 0 }));
vi.mock('../src/core/render/rhwp.js', async (orig) => {
  const m = await orig<typeof import('../src/core/render/rhwp.js')>();
  return {
    ...m,
    tooBigForRhwp: async () => w.pages,
    rhwpConvert: async () => { w.converted++; throw new Error('바꾸기를 부르면 안 됨'); },
  };
});

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-r64-hsplit-data-');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { splitHangul } = await import('../src/core/merge/index.js');
const { errorText } = await import('../src/core/errors.js');

const dir = tempDir('kordoc-ai-r64-hsplit-');

describe('W6: HWP 나누기의 큰 문서 검사', () => {
  it('쪽 수가 상한을 넘는 HWP 는 바꾸기 전에 거절한다', async () => {
    const hwp = join(dir, '큰.hwp');
    writeFileSync(hwp, Buffer.from('HWP Document File'));
    w.pages = 12_345;
    const msg = await splitHangul({ path: hwp, output_dir: join(dir, 'out') }, new AbortController().signal).then(() => 'OK', (e: unknown) => errorText(e));
    expect(msg).toMatch(/약 12345쪽.*HWPX로 저장/);
    expect(w.converted).toBe(0);
  });
});

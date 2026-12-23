/** 62차 리뷰 L: 쪽 맞춤을 사본에서 다시 하면(more) "_쪽맞춤_쪽맞춤" 이름의 새 사본이 생기고 중간 사본이 남았다
 *  → 앱이 만든 사본이면(이름 꼬리 _쪽맞춤, 앱이 마지막으로 쓴 판 그대로) 같은 이름으로 다시 쓴다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { r47Env } from './review47-env.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { pageFit } from '../src/core/page-fit/index.js';
import { wipeTraces } from '../src/core/privacy/wipe.js';

let env: ReturnType<typeof r47Env>;
beforeAll(() => { env = r47Env('pagefit62'); });

const LINE = '가온시는 문서 업무 시간을 줄이려고 표준 서식과 자동 취합을 함께 도입하며 담당자 교육을 병행한다.';

/** 덩어리마다 줄 수(lens), 덩어리 사이는 쪽 나누기 (review58 과 같은 꼴) */
async function blocks(lens: number[]): Promise<Uint8Array> {
  const md = lens.flatMap((n) => Array.from({ length: n }, (_, i) => `${i + 1}) ${LINE}`)).join('\n\n');
  const zip = await JSZip.loadAsync(await markdownToHwpx(md));
  let sec = await zip.file('Contents/section0.xml')!.async('string');
  let k = 0;
  sec = sec.replace(/<hp:p\b([^>]*)>(?=<hp:run[^>]*><hp:t>1\))/g, (m, a) => (k++ === 0 ? m : `<hp:p${a.replace(/\spageBreak="0"/, '')} pageBreak="1">`));
  zip.file('Contents/section0.xml', sec);
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
}

describe('사본에서 다시 하는 쪽 맞춤', () => {
  it('앱이 만든 사본은 같은 이름으로 다시 쓰고, 사람이 고친 사본은 새 사본', async () => {
    const src = join(env.work, '보고서.hwpx');
    writeFileSync(src, await blocks(Array(7).fill(44)));
    const first = await pageFit({ path: src });
    expect(first.more).toBe(true);
    expect(basename(first.output_path!)).toBe('보고서_쪽맞춤.hwpx');
    const second = await pageFit({ path: first.output_path! });
    expect(second.output_path).toBe(first.output_path);
    expect(second.pages_after).toBeLessThan(first.pages_after);
    expect(readdirSync(env.out).filter((n) => n.includes('쪽맞춤'))).toEqual(['보고서_쪽맞춤.hwpx']);

    // 한글에서 고쳐 저장한 사본(앱이 쓴 판이 아님)은 덮지 않는다
    const edited = join(env.out, '보고서_쪽맞춤.hwpx');
    writeFileSync(edited, await blocks(Array(7).fill(44)));
    const third = await pageFit({ path: edited });
    // 꼬리는 한 번만 붙인다 (97차 k42: "보고서_쪽맞춤_쪽맞춤.hwpx" 였다)
    expect(basename(third.output_path!)).toBe('보고서_쪽맞춤 (2).hwpx');
  }, 120_000);

  it('작업 흔적을 지운 뒤 사본에서 다시 하면(기록이 없어 앱이 쓴 판인지 모른다) 사본을 덮지 않고 "이름_쪽맞춤 (2)" 로 만든다', async () => {
    const src = join(env.work, '계획.hwpx');
    writeFileSync(src, await blocks(Array(7).fill(44)));
    const first = await pageFit({ path: src });
    expect(basename(first.output_path!)).toBe('계획_쪽맞춤.hwpx');
    // 지우기에는 늘 임시 폴더를 준다 (빼면 실제 임시 폴더·앱 데이터를 훑는다)
    const temp = join(env.base, 'temp');
    mkdirSync(temp, { recursive: true });
    wipeTraces({ data: env.data, temp });
    const again = await pageFit({ path: first.output_path! });
    expect(basename(again.output_path!)).toBe('계획_쪽맞춤 (2).hwpx');
    // 그 사본에서 또 하면 앱이 쓴 판이라 같은 이름에 다시 쓴다
    if (again.more) expect((await pageFit({ path: again.output_path! })).output_path).toBe(again.output_path);
    expect(readdirSync(env.out).filter((n) => n.startsWith('계획')).sort()).toEqual(['계획_쪽맞춤 (2).hwpx', '계획_쪽맞춤.hwpx']);
  }, 120_000);
});

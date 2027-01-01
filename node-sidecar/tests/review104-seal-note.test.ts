/** 104차: 도장이 글자에서 벗어났을 수 있다는 kordoc 의 경고(여러 줄 문단·여러 쪽에 걸친 표·조판 못 한 문서)를 버려서 찍었다고만 알렸다 */
import { beforeAll, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { setupEnv } from './doc-helpers.js';
import { seal } from '../src/core/hwpx-tools/index.js';

let env: ReturnType<typeof setupEnv>;
let img: string;
beforeAll(() => {
  env = setupEnv();
  img = join(env.work, '도장.png');
  writeFileSync(img, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
});

const sealed = async (name: string, md: string) => {
  const path = join(env.work, name);
  writeFileSync(path, new Uint8Array(await markdownToHwpx(md, { warnings: [] })));
  return seal({ path, image_path: img, anchor: '(인)' });
};

describe('도장 자리 확인 알림', () => {
  it('여러 줄 문단의 뒷줄에 찍으면 자리를 확인하라고 알린다', async () => {
    const r = await sealed('긴 문단.hwpx', `# 확인서\n\n${'위 내용이 사실과 다름없음을 확인합니다. '.repeat(6)}신청인 김가온 (인)\n`);
    expect(r).toMatchObject({ placed: 1, anchor: '(인)', note: expect.stringMatching(/자리를 확인하고/) });
  });

  it('한 줄에 찍으면 알리지 않는다', async () => {
    const r = await sealed('한 줄.hwpx', '# 확인서\n\n신청인 김가온 (인)\n');
    expect(r.placed).toBe(1);
    expect(r.note).toBeUndefined();
  });
});

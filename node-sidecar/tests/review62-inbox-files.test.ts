/** 62차 리뷰: 받은 공문 넣기
 *  L1 문서번호 없는 같은 공문을 "공문 (1).txt" 로 다시 받아 넣으면 두 줄이 생기고 효과 집계에 두 번 들어갔다 → 읽은 글 지문으로 같은 공문 */

import { describe, it, expect, vi } from 'vitest';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const TEXT = ['가온시 체육회', '수신 각 시군 체육회장', '제목 선수 명단 제출', '1. 선수 명단을 12. 20.(일)까지 제출하여 주시기 바랍니다. 끝.', '가온시체육회장'].join('\n');

describe('L1 문서번호 없는 같은 공문을 다른 이름으로 다시 넣기', () => {
  it('"공문 (1).txt" 는 새 줄을 만들지 않고 added 0 (효과 집계도 한 번)', async () => {
    const env = setupEnv();
    const a = join(env.work, '공문.txt');
    const b = join(env.work, '공문 (1).txt');
    writeFileSync(a, TEXT);
    copyFileSync(a, b);
    const r1 = await call('inbox_add', { paths: [a] });
    const r2 = await call('inbox_add', { paths: [b] });
    expect(r1.items[0].doc_number).toBeUndefined();
    expect([r1.added, r2.added]).toEqual([1, 0]);
    expect(r2.items[0].id).toBe(r1.items[0].id);
    expect((await call('inbox_list')).items).toHaveLength(1);
  });

  it('글이 다른 공문은 따로 넣는다', async () => {
    const env = setupEnv();
    const a = join(env.work, '공문.txt');
    const b = join(env.work, '공문 (1).txt');
    writeFileSync(a, TEXT);
    writeFileSync(b, TEXT.replace('12. 20.(일)', '12. 22.(화)'));
    await call('inbox_add', { paths: [a] });
    expect((await call('inbox_add', { paths: [b] })).added).toBe(1);
    expect((await call('inbox_list')).items).toHaveLength(2);
  });
});

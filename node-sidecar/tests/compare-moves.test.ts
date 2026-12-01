/** 비교: 띄어쓰기만 다른 것·한 줄 옮긴 것을 "변경"으로 부풀리지 않는다 */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
const { diffBlockLists, diffFiles, wordDiff } = await import('../src/core/comparator/index.js');

describe('비교 부풀림', () => {
  it('예산 목록에서 한 줄만 옮기면 신설 1·삭제 1, 나머지는 같음', async () => {
    const d = mkdtempSync(join(tmpdir(), 'kd-cmp-'));
    const items = ['ㅇ 강사료 2,400,000원', 'ㅇ 교재비 600,000원', 'ㅇ 송출 장비 임차 1,200,000원', 'ㅇ 다과비 300,000원', 'ㅇ 홍보물 제작 450,000원', 'ㅇ 현수막 120,000원'];
    const a = join(d, 'a.hwpx'), b = join(d, 'b.hwpx');
    writeFileSync(a, Buffer.from(await markdownToHwpx(`# 예산\n\n${items.join('\n\n')}`)));
    writeFileSync(b, Buffer.from(await markdownToHwpx(`# 예산\n\n${[...items.slice(1), items[0]].join('\n\n')}`)));
    expect((await diffFiles(a, b)).stats).toMatchObject({ added: 1, removed: 1, modified: 0 });
  }, 60_000);

  it('HWP(빈칸 여럿)와 HWPX(한 칸) 판 사이에서 한 줄 옮겨도 신설 1·삭제 1', () => {
    const P = (text: string) => ({ type: 'paragraph', text }) as never;
    const items = ['ㅇ 강사료 2,400,000원', 'ㅇ 교재비 600,000원', 'ㅇ 송출 장비 임차 1,200,000원', 'ㅇ 다과비 300,000원', 'ㅇ 홍보물 제작 450,000원', 'ㅇ 현수막 120,000원'];
    const r = diffBlockLists(items.map((s) => P(s.replace(/ /g, '  '))), [...items.slice(1), items[0]].map(P));
    expect(r.stats).toMatchObject({ added: 1, removed: 1, modified: 0 });
  });

  it('낱말 비교에서 빈칸 길이·탭 차이는 바뀐 곳이 아니다', () => {
    const r = wordDiff('일    시 : 10월\t1일', '일 시 : 10월 1일');
    expect([...r.old, ...r.new].some((s) => s.changed)).toBe(false);
    expect(wordDiff('2,400,000원', '2,600,000원').new.some((s) => s.changed)).toBe(true);
  });
});

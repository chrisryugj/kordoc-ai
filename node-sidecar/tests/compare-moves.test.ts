/** 비교: 띄어쓰기만 다른 것·한 줄 옮긴 것을 "변경"으로 부풀리지 않는다 */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
const { compareRows, diffBlockLists, diffFiles, settleDiff, wordDiff } = await import('../src/core/comparator/index.js');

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

describe('같은 것과 바뀐 것 가르기 (35차)', () => {
  const P = (text: string) => ({ type: 'paragraph', text }) as never;
  const H = (text: string) => ({ type: 'heading', level: 2, text }) as never;
  const I = (bytes: number[]) => ({ type: 'image', imageData: { data: new Uint8Array(bytes), mimeType: 'image/png' } }) as never;

  it('그림만 바꾸면 "변경"이고 목록에 "[그림 바뀜]" (두 문서 내용이 같다고 내던 것)', () => {
    const r = settleDiff(diffBlockLists([P('제1조'), I([1, 2, 3]), P('제2조')], [P('제1조'), I([9, 9, 9]), P('제2조')]));
    expect(r.stats).toMatchObject({ modified: 1, unchanged: 2 });
    expect(compareRows(r.diffs).find((x) => x.type === 'modified')?.new).toBe('[그림 바뀜]');
    // 같은 그림은 그대로 "같음"
    expect(settleDiff(diffBlockLists([I([1, 2, 3])], [I([1, 2, 3])])).stats).toMatchObject({ modified: 0, unchanged: 1 });
  });

  it('제목으로 바꾼 줄·자소가 갈라진 같은 글은 "같음" (손대지 않은 앞뒤까지 뺌·새로 넣음이던 것)', () => {
    const r = settleDiff(diffBlockLists([P('제1조 목적'), P('제2조 정의'), P('제3조 적용')], [P('제1조 목적'), H('제2조 정의'), P('제3조 적용'.normalize('NFD'))]));
    expect(r.stats).toMatchObject({ added: 0, removed: 0, unchanged: 3 });
  });

  it('구분선만 넣은 차이는 숫자에도 목록에도 없다 (머리 숫자 1, 목록 빈 것)', async () => {
    const d = mkdtempSync(join(tmpdir(), 'kd-cmp-sep-'));
    const a = join(d, 'a.hwpx'), b = join(d, 'b.hwpx');
    writeFileSync(a, Buffer.from(await markdownToHwpx('# 제목\n\n첫 문단\n\n둘째 문단')));
    writeFileSync(b, Buffer.from(await markdownToHwpx('# 제목\n\n첫 문단\n\n---\n\n둘째 문단')));
    const diff = await diffFiles(a, b);
    expect(diff.stats).toMatchObject({ added: 0, removed: 0, modified: 0 });
    expect(compareRows(diff.diffs)).toEqual([]);
  }, 60_000);
});


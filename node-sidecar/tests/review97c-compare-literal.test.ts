/** 3회차: 문서 비교(나란히 보기·대조표)가 블록 글을 마크다운처럼 풀던 자리.
 *  kordoc 블록 글(IR)의 표기는 "\$" 와 "\<sup>"·"\<sub>"·"\<u>" 뿐이고 그 밖의 역슬래시는 원문 글자다. 마크다운 목록으로 풀어
 *  바뀐 곳 목록의 "\\192.168.0.5\총무과" 가 "\192.168.0.5\총무과", "C:\_work\(3).hwp" 가 "C:_work(3).hwp" 로 보이고,
 *  쪽 글과 맞지 않아 바뀐 낱말 하나의 표시 상자가 역슬래시마다 조각났다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';
import { literalHwpx } from './review97b-literal-doc.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const MD = `# 계획

@@가@@

@@나@@

@@다@@

| 구분 | 내용 |
| --- | --- |
| 가 | @@가@@ |

<table><tr><th colspan="2">병합</th></tr><tr><td>가</td><td>@@가@@</td></tr></table>
`;
// 한글에 보이는 글 그대로 (n 만 다른 두 문서)
const literal = (n: string) => ({
  '@@가@@': `공유 폴더 \\\\192.168.0.5\\총무과 에 ${n}건을 올린다.`,
  '@@나@@': `단가는 US$${n} 이고 자리는 C:\\_work\\(${n}).hwp 이다.`,
  '@@다@@': `굵게는 <b> 로, 첨자는 <sup>${n}</sup> 로, 꺾쇠는 &lt;붙임&gt; 과 \\<b> 로 적는다.`,
});

interface Change { id: number; old: string; new: string; old_page?: number }
interface Side { marks: Array<{ change: number }> }

describe('문서 비교: 바뀐 곳의 글이 문서에 적힌 글자 그대로다', () => {
  let changes: Change[];
  let old: Side;
  beforeAll(async () => {
    const env = setupEnv();
    const a = join(env.work, '앞.hwpx');
    const b = join(env.work, '뒤.hwpx');
    writeFileSync(a, await literalHwpx(MD, literal('3')));
    writeFileSync(b, await literalHwpx(MD, literal('5')));
    const r = await call('compare_visual', { old_path: a, new_path: b });
    changes = r.changes;
    old = r.old;
  });

  it('문단: 역슬래시·"$"·태그 꼴 글자·문자 참조 꼴이 그대로', () => {
    expect(changes.map((c) => c.old)).toEqual(expect.arrayContaining([literal('3')['@@가@@'], literal('3')['@@나@@'], literal('3')['@@다@@']]));
    expect(changes.map((c) => c.new)).toEqual(expect.arrayContaining([literal('5')['@@가@@'], literal('5')['@@나@@'], literal('5')['@@다@@']]));
  });

  it('표 칸·병합 칸: 같은 글', () => {
    const tables = changes.filter((c) => c.old.includes('│'));
    expect(tables).toHaveLength(2);
    for (const t of tables) {
      expect(t.old).toContain(`가 │ ${literal('3')['@@가@@']}`);
      expect(t.new).toContain(`가 │ ${literal('5')['@@가@@']}`);
    }
  });

  it('쪽 위 표시: 바뀐 낱말 둘에 상자 둘 (역슬래시에서 조각나지 않는다)', () => {
    const para = changes.find((c) => c.old === literal('3')['@@나@@'])!;
    expect(para.old_page).toBe(1);
    expect(old.marks.filter((m) => m.change === para.id)).toHaveLength(2);
  });
});

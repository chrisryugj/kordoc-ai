/** 52차 리뷰: 비교
 *  L5 신구대조표 엑셀 한 칸이 엑셀 한도(32,767자)를 넘음 · L6 그림만 바뀐 곳이 바뀐 곳 목록에 "[그림] → [그림]" 으로, 쪽 자리 없이 나옴 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe('L5 신구대조표 엑셀', () => {
  it('1,000줄 표 하나가 바뀌어도 칸 글은 32,767자 안이고, 자른 칸에는 잘랐다고 적는다', async () => {
    const rows = (v: string) => Array.from({ length: 1000 }, (_, i) => `| ${i + 1} | 가온시 ${i + 1}번 사업 담당 부서 | 사업비 ${i + 1}백만원${i === 200 ? v : ''} |`).join('\n');
    const doc = (v: string) => `# 가온시 사업 목록\n\n| 번호 | 사업 | 예산 |\n| --- | --- | --- |\n${rows(v)}\n`;
    const a = join(env.work, '사업목록_현행.hwpx');
    const b = join(env.work, '사업목록_개정안.hwpx');
    writeFileSync(a, Buffer.from(await markdownToHwpx(doc(''))));
    writeFileSync(b, Buffer.from(await markdownToHwpx(doc(' (증액)'))));
    const r = await call('compare', { old_path: a, new_path: b, export: 'xlsx', output_path: join(env.out, '대조표.xlsx') });
    expect(r.stats.modified).toBeGreaterThan(0);
    expect(Math.max(...r.rows.map((x: { new: string }) => x.new.length))).toBeGreaterThan(32767); // 화면 대조표 글은 자르지 않는다
    const zip = await JSZip.loadAsync(readFileSync(r.output_path));
    const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    const cells = [...xml.matchAll(/<t xml:space="preserve">([\s\S]*?)<\/t>/g)].map((m) => m[1].replace(/&(amp|lt|gt|quot|apos);/g, '_'));
    expect(Math.max(...cells.map((c) => c.length))).toBeLessThanOrEqual(32767);
    expect(cells.some((c) => c.includes('32,767자를 넘어 뒤를 잘랐습니다'))).toBe(true);
  }, 120_000);
});

describe('L6 그림만 바뀐 곳', () => {
  it('바뀐 곳 목록이 대조표와 같은 "[그림 바뀜]" 이고 두 쪽의 그림 자리를 짚는다', async () => {
    const sharp = (await import('sharp')).default;
    const png = async (color: string) => (await sharp({ create: { width: 200, height: 120, channels: 3, background: color } }).png().toBuffer()).toString('base64');
    const doc = async (color: string) => Buffer.from(await markdownToHwpx(`# 가온시 홍보물\n\n가온시 축제 안내입니다.\n\n![포스터](data:image/png;base64,${await png(color)})\n\n많은 참여 바랍니다.\n`));
    const a = join(env.work, '홍보_현행.hwpx');
    const b = join(env.work, '홍보_개정.hwpx');
    writeFileSync(a, await doc('#ff0000'));
    writeFileSync(b, await doc('#0000ff'));
    const r = await call('compare_visual', { old_path: a, new_path: b });
    expect(r.rows.some((x: { new: string }) => x.new === '[그림 바뀜]')).toBe(true);
    const ch = r.changes.find((c: { type: string }) => c.type === 'modified');
    expect(ch).toMatchObject({ old: '[그림]', new: '[그림 바뀜]', old_page: 1, new_page: 1 });
    // 짚는 자리는 그림이 놓인 높이 (제목·첫 문단 아래, 끝 문단 위)
    for (const side of [r.old, r.new]) {
      const m = side.marks.find((x: { change: number }) => x.change === ch.id);
      expect(m).toBeTruthy();
      expect(m.h).toBeGreaterThan(0.05);
      expect(m.y).toBeGreaterThan(0.15);
      expect(m.y + m.h).toBeLessThan(0.35);
    }
  }, 120_000);
});

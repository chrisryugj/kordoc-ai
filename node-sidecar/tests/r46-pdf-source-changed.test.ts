/** 46차: 넣은 뒤 원본이 바뀌거나 없어졌을 때 저장을 멈추는 알림(SOURCE_CHANGED)이 어느 파일인지 말하지 않는다.
 *  책상에 파일이 여럿이면 "그 파일을 빼고 다시 넣으세요" 의 "그 파일"을 사용자가 찾을 길이 없다. 지운·옮긴 파일도 "바뀌었습니다" 로 알린다 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { scratchEnv } from './review46-env.js';
import { pdfCompose, pdfOpen } from '../src/core/pdf-pages/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof scratchEnv>;
const make = async (path: string, labels: string[]) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const l of labels) doc.addPage([595, 842]).drawText(l, { x: 60, y: 700, size: 40, font });
  writeFileSync(path, await doc.save());
};
beforeAll(() => { env = scratchEnv('source-changed'); });

const save = (pages: Array<{ path: string; page: number }>) => pdfCompose({ source: pages[0].path, output_dir: env.out, outputs: [{ name: '합본', pages }] }, new AbortController().signal);

describe('저장 전 원본 확인 알림', () => {
  it('R46-P3a 파일 셋 가운데 하나가 바뀌면 알림에 그 파일 이름이 있어야 한다', async () => {
    const [a, b, c] = ['가.pdf', '나.pdf', '다.pdf'].map((n) => join(env.work, n));
    await make(a, ['A1']); await make(b, ['B1', 'B2']); await make(c, ['C1']);
    for (const p of [a, b, c]) await pdfOpen({ path: p });
    await make(b, ['B0', 'B1', 'B2']);
    utimesSync(b, new Date(), new Date(Date.now() + 5000));
    const err = await save([{ path: a, page: 1 }, { path: b, page: 2 }, { path: c, page: 1 }]).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('나.pdf');
  });

  it('R46-P3b 넣은 파일을 지웠거나 옮겼으면 "바뀌었습니다" 가 아니라 찾을 수 없다고 (그 파일 이름과 함께)', async () => {
    const d = join(env.work, '라.pdf');
    await make(d, ['D1']);
    await pdfOpen({ path: d });
    unlinkSync(d);
    const err = await save([{ path: d, page: 1 }]).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/찾을 수 없|옮겼|지웠/);
    expect((err as Error).message).toContain('라.pdf');
  });
});

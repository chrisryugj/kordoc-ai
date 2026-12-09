/** 46차: 돌린 쪽을 복제하면(복제는 돌린 각까지 그대로 옮긴다, model.ts duplicate) 사본 쪽이 각을 두 번 더한다 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { scratchEnv } from './review46-env.js';
import sharp from 'sharp';
import { pdfCompose, pdfToImages } from '../src/core/pdf-pages/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof scratchEnv>;
let A: string;
beforeAll(async () => {
  env = scratchEnv('dup-rotate');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const label of ['A1', 'A2']) doc.addPage([595, 842]).drawText(label, { x: 60, y: 700, size: 40, font });
  A = join(env.work, '가.pdf');
  writeFileSync(A, await doc.save());
});

const angles = async (p: string) => (await PDFDocument.load(readFileSync(p))).getPages().map((pg) => pg.getRotation().angle);
const compose = (pages: Array<{ path: string; page: number; rotate?: number }>) =>
  pdfCompose({ source: A, output_dir: env.out, outputs: [{ name: '복제', pages }] }, new AbortController().signal);

describe('pdf_compose 복제 + 돌리기', () => {
  it('R46-P1a 오른쪽으로 돌린 쪽을 복제(둘 다 90): 사본도 90 이어야 한다', async () => {
    const r = await compose([{ path: A, page: 1, rotate: 90 }, { path: A, page: 1, rotate: 90 }]);
    expect(await angles(r.outputs[0].output_path)).toEqual([90, 90]);
  });

  it('R46-P1b 앞 것만 돌리고 뒤 사본은 그대로(90, 0): 사본은 0 이어야 한다', async () => {
    const r = await compose([{ path: A, page: 1, rotate: 90 }, { path: A, page: 1 }]);
    expect(await angles(r.outputs[0].output_path)).toEqual([90, 0]);
  });

  it('R46-P1c 같은 쪽 세 번(90·90·90): 모두 90', async () => {
    const r = await compose([{ path: A, page: 2, rotate: 90 }, { path: A, page: 2, rotate: 90 }, { path: A, page: 2, rotate: 90 }]);
    expect(await angles(r.outputs[0].output_path)).toEqual([90, 90, 90]);
  });

  it('R46-P1d 그림으로 저장(pdf_to_images items)도 같은 길: 오른쪽으로 돌린 쪽 복제 두 장이 둘 다 가로여야 한다', async () => {
    const r = await pdfToImages({ items: [{ path: A, page: 1, rotate: 90 }, { path: A, page: 1, rotate: 90 }], source: A, output_dir: env.out, dpi: 72 }, new AbortController().signal);
    const shapes = await Promise.all(r.files.map(async (f) => { const m = await sharp(f).metadata(); return m.width! > m.height! ? '가로' : '세로'; }));
    expect(shapes).toEqual(['가로', '가로']);
  });
});

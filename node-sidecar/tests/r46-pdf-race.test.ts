/** 46차: 같은 이름으로 동시에 저장하면(PDF 작업 저장과 서무 도구가 겹침 등) 이름을 잡지 않고(claim 없음) 쓰기 직전에 골라
 *  두 작업이 한 파일에 쓰고 둘 다 성공으로 알린다 (그림으로 저장은 폴더를 바로 만들어 겹치지 않았다) */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { scratchEnv } from './review46-env.js';
import { pdfCompose } from '../src/core/pdf-pages/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof scratchEnv>;
let A: string;
let B: string;
beforeAll(async () => {
  env = scratchEnv('race');
  const make = async (name: string, labels: string[]) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const l of labels) doc.addPage([595, 842]).drawText(l, { x: 60, y: 700, size: 40, font });
    const p = join(env.work, name);
    writeFileSync(p, await doc.save());
    return p;
  };
  A = await make('가.pdf', ['A1', 'A2', 'A3']);
  B = await make('나.pdf', ['B1', 'B2']);
});

describe('같은 이름 동시 저장', () => {
  it('R46-P2a pdf_compose 두 개가 같은 이름이면 서로 다른 파일로 (뒤 작업이 앞 결과를 덮지 않게)', async () => {
    const dir = join(env.out, 'compose');
    const one = (path: string, n: number) => pdfCompose({ source: path, output_dir: dir, outputs: [{ name: '정리', pages: Array.from({ length: n }, (_, i) => ({ path, page: i + 1 })) }] }, new AbortController().signal);
    const [a, b] = await Promise.all([one(A, 3), one(B, 2)]);
    expect(a.outputs[0].output_path).not.toBe(b.outputs[0].output_path);
    expect(readdirSync(dir).filter((f) => f.endsWith('.pdf'))).toHaveLength(2);
  });

});

/** 49차 리뷰: 함께 도는 두 인쇄 요청의 임시 PDF 이름이 겹치지 않는다
 *  실제 프린터에는 보내지 않는다: lp 를 가짜로 바꿔, 넘겨받은 임시 PDF 를 그 순간 읽어 둔다 (실제 lp 도 돌아오기 전에 파일을 대기열로 옮긴다) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PDFDocument } from 'pdf-lib';
import { tempDir } from './tmp-dirs.js';

const sent: Array<{ file: string; bytes: Buffer }> = [];
vi.mock('node:child_process', async (orig) => {
  const actual = await orig<typeof import('node:child_process')>();
  const fake = ((..._a: unknown[]) => { throw new Error('콜백 꼴은 쓰지 않음'); }) as unknown as typeof actual.execFile;
  (fake as unknown as Record<symbol, unknown>)[promisify.custom] = async (cmd: string, args: string[]) => {
    if (cmd !== 'lp') throw new Error(`예상 밖 명령 ${cmd}`);
    const file = args.at(-1)!;
    await new Promise((r) => setTimeout(r, 5));
    sent.push({ file, bytes: readFileSync(file) });
    return { stdout: `request id is fake-${sent.length} (1 file(s))\n`, stderr: '' };
  };
  return { ...actual, execFile: fake, default: { ...actual, execFile: fake } };
});

import { reload } from '../src/infra/config.js';
import { printFiles } from '../src/core/print/index.js';

const base = tempDir('kordoc-r49-print-');
const pdf = async (text: string) => {
  const d = await PDFDocument.create();
  d.addPage([200, 200]).drawText(text, { x: 20, y: 100, size: 12 });
  return Buffer.from(await d.save());
};
let A: Buffer;
let B: Buffer;
const pa = join(base, 'print-a.pdf');
const pb = join(base, 'print-b.pdf');

beforeAll(async () => {
  const data = join(base, 'appdata');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ convert: { output_dir: join(base, 'out'), ocr: 'off' } }));
  process.env.KORDOC_AI_DATA_DIR = data;
  reload();
  A = await pdf('Gaon A');
  B = await pdf('Gaon B');
  writeFileSync(pa, A);
  writeFileSync(pb, B);
});

describe('P1. 함께 도는 두 인쇄', () => {
  it.skipIf(process.platform === 'win32')('같은 시각·같은 차례여도 서로의 임시 PDF 를 덮지 않는다', async () => {
    let wrong = 0;
    for (let k = 0; k < 30; k++) {
      sent.length = 0;
      const s = new AbortController().signal;
      await Promise.all([printFiles({ files: [pa] }, s), printFiles({ files: [pb] }, s)]);
      if (new Set(sent.map((x) => x.file)).size < 2) wrong++;
      const got = sent.map((x) => (x.bytes.equals(A) ? 'a' : x.bytes.equals(B) ? 'b' : '?')).sort().join('');
      if (got !== 'ab') wrong++;
    }
    expect(wrong).toBe(0);
  });
});

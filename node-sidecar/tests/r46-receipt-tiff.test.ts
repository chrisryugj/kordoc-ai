/** 46차: 여러 장 TIFF(스캐너·팩스로 영수증을 한 파일에 몰아 스캔)는 여러 쪽 PDF 처럼 장마다 영수증 한 장이어야 한다 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { RECEIPTS, scratchEnv } from './review46-env.js';
import { ocrModelsReady } from '../src/core/system/index.js';
import { receiptRead } from '../src/core/receipt/read.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const FX = RECEIPTS;
let env: ReturnType<typeof scratchEnv>;
let tiff: string;

/** 그림 여러 장을 같은 크기 흰 바탕에 놓아 한 TIFF 의 장으로 */
async function multiTiff(files: string[]): Promise<Buffer> {
  const metas = await Promise.all(files.map((f) => sharp(f).metadata()));
  const w = Math.max(...metas.map((m) => m.width!));
  const h = Math.max(...metas.map((m) => m.height!));
  const tall = await sharp({ create: { width: w, height: h * files.length, channels: 3, background: '#ffffff' } })
    .composite(files.map((input, i) => ({ input, top: h * i, left: 0 })))
    .raw().toBuffer({ resolveWithObject: true });
  return sharp(tall.data, { raw: { width: w, height: h * files.length, channels: tall.info.channels, pageHeight: h } }).tiff({ compression: 'lzw' }).toBuffer();
}

beforeAll(async () => {
  env = scratchEnv('receipt-tiff');
  tiff = join(env.work, '영수증 두 장 스캔.tif');
  writeFileSync(tiff, await multiTiff([join(FX, 'simple.png'), join(FX, 'restaurant.png')]));
});

describe('receipt_read 여러 장 TIFF', () => {
  it.skipIf(!ocrModelsReady())('R46-R1 두 장 TIFF → 영수증 두 줄(36,000 · 30,000), 아니면 빠진 장을 알린다', async () => {
    const r = await receiptRead({ paths: [tiff] }, new AbortController().signal);
    const totals = r.receipts.map((x) => x.fields.total?.value);
    // 한 줄로 합쳐 읽으면 한 장의 합계만 남고 다른 장은 말없이 빠진다
    expect(totals.length === 2 || r.warnings.some((w) => /장|쪽/.test(w))).toBe(true);
    expect(totals).toEqual(['36000', '30000']);
  }, 180_000);
});

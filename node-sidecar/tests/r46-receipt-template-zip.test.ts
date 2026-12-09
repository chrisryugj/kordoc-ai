/** 46차: 지출조서 서식 읽기(core/receipt/template.ts)는 JSZip async('text') 로 구역 XML 을 상한 없이 끝까지 푼다.
 *  다른 길(미리보기 안내문·합치기·서식 읽기)은 files/zip-read 의 상한(kordoc 과 같은 256MB, KORDOC_MAX_UNZIP_MB)으로 끊는다.
 *  상한을 4MB 로 줄여 작은 파일로 잰다(zip-limits.test.ts 와 같은 방법) */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { scratchEnv } from './review46-env.js';
import { templateLearn } from '../src/core/receipt/template.js';
import { receiptReport } from '../src/core/receipt/report.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof scratchEnv>;
let bomb: string;
const before = process.env.KORDOC_MAX_UNZIP_MB;

beforeAll(async () => {
  env = scratchEnv('receipt-zip');
  const md = ['# 지출조서', '', '| 연번 | 지출일자 | 거래처 | 금액 | 비고 |', '| --- | --- | --- | --- | --- |', '|  |  |  |  |  |', '|  |  |  |  |  |', '| 합계 |  |  |  |  |', ''].join('\n');
  const zip = await JSZip.loadAsync(await markdownToHwpx(md));
  const name = Object.keys(zip.files).find((n) => /section0\.xml$/i.test(n))!;
  const xml = await zip.file(name)!.async('text');
  // 구역 XML 끝(닫는 태그 앞)에 빈칸 16MB: 압축하면 수십 KB
  const at = xml.lastIndexOf('</');
  zip.file(name, xml.slice(0, at) + ' '.repeat(16 * 1024 * 1024) + xml.slice(at));
  bomb = join(env.work, '받은 지급조서.hwpx');
  writeFileSync(bomb, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  process.env.KORDOC_MAX_UNZIP_MB = '4';
});
afterAll(() => { if (before === undefined) delete process.env.KORDOC_MAX_UNZIP_MB; else process.env.KORDOC_MAX_UNZIP_MB = before; });

describe('지출조서 서식: 압축 폭탄 상한', () => {
  it('R46-R2a 서식 등록(receipt_template_learn)도 상한을 넘는 구역은 풀지 않는다', async () => {
    await expect(templateLearn({ path: bomb, save: false }, new AbortController().signal)).rejects.toThrow(/너무 커서/);
  });
  it('R46-R2b 그때그때 고른 서식(receipt_report form_path)도 상한을 넘는 구역은 풀지 않는다', async () => {
    const rows = [{ date: '2026-11-04', vendor: '가온문구', brn: '', purpose: '볼펜', amount: '18000', payment: '카드', note: '', supply: '', vat: '', approval: '', owner: '', address: '' }];
    await expect(receiptReport({ rows, save: false, form_path: bomb }, new AbortController().signal)).rejects.toThrow(/너무 커서/);
  });
});

/** 61차 L: 인쇄·합본이 파일마다 브라우저를 새로 띄웠다(다섯 파일 2.36초, 한 번 띄우면 0.48초).
 *  한 번의 인쇄·합본 안에서는 브라우저 하나를 같이 쓰고 끝나면 닫는다. 다 쓴 탭은 닫는다.
 *  브라우저는 가짜(띄운 수·닫은 수를 센다, 찍으면 한 쪽 PDF), 인쇄 명령(lp)도 가짜: 실제 프린터에는 보내지 않는다 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const fake = vi.hoisted(() => ({ launches: 0, closes: 0, tabs: 0, tabCloses: 0, fail: false, alive: [] as Array<{ connected: boolean }> }));
vi.mock('puppeteer-core', async () => {
  const { PDFDocument } = await import('pdf-lib');
  return {
    default: {
      launch: async () => {
        fake.launches++;
        if (fake.fail) throw new Error('Failed to launch the browser process!');
        const browser = {
          connected: true,
          newPage: async () => {
            fake.tabs++;
            return {
              setJavaScriptEnabled: async () => undefined,
              setRequestInterception: async () => undefined,
              on: () => undefined,
              setContent: async () => undefined,
              goto: async () => undefined,
              pdf: async () => { const d = await PDFDocument.create(); d.addPage([200, 200]); return d.save(); },
              close: async () => { fake.tabCloses++; },
            };
          },
          close: async () => { fake.closes++; browser.connected = false; },
        };
        fake.alive.push(browser);
        return browser;
      },
    },
  };
});
vi.mock('node:child_process', async (orig) => {
  const actual = await orig<typeof import('node:child_process')>();
  const exec = ((..._a: unknown[]) => { throw new Error('콜백 꼴은 쓰지 않음'); }) as unknown as typeof actual.execFile;
  (exec as unknown as Record<symbol, unknown>)[promisify.custom] = async (cmd: string) => {
    if (cmd !== 'lp' && !/powershell/i.test(cmd)) throw new Error(`예상 밖 명령 ${cmd}`);
    return { stdout: 'request id is fake-1 (1 file(s))\n', stderr: '' };
  };
  return { ...actual, execFile: exec, default: { ...actual, execFile: exec } };
});
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
process.env.PUPPETEER_EXECUTABLE_PATH = process.execPath;

import { tempDir } from './tmp-dirs.js';
import { sample } from './doc-helpers.js';
import { BROWSER_BLOCKED, pagesToPdf, withBrowserSession } from '../src/core/export/chromium.js';
import { bundlePdf } from '../src/core/export/index.js';
import { printFiles } from '../src/core/print/index.js';

const dir = tempDir('kordoc-r61-reuse-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="794" height="1123"><text x="80" y="120">가온시</text></svg>';
async function* onePage() { yield { svg, width: 794, height: 1123 }; }
beforeEach(() => { Object.assign(fake, { launches: 0, closes: 0, tabs: 0, tabCloses: 0, fail: false, alive: [] }); });

describe('61차: 한 묶음 안에서는 브라우저 하나', () => {
  it('묶음 안의 PDF 다섯 개는 브라우저를 한 번 띄우고 끝나면 닫는다 (탭은 쓸 때마다 닫는다)', async () => {
    await withBrowserSession(async () => { for (let i = 0; i < 5; i++) await pagesToPdf(onePage()); });
    expect(fake.launches).toBe(1);
    expect(fake.closes).toBe(1);
    expect(fake.tabCloses).toBe(fake.tabs);
  });

  it('묶음 밖에서는 예전처럼 PDF 마다 띄우고 닫는다', async () => {
    for (let i = 0; i < 3; i++) await pagesToPdf(onePage());
    expect(fake.launches).toBe(3);
    expect(fake.closes).toBe(3);
  });

  it('묶음 안에서 브라우저가 죽으면 다음 파일은 새로 띄운다', async () => {
    await withBrowserSession(async () => {
      await pagesToPdf(onePage());
      fake.alive[0].connected = false;
      await pagesToPdf(onePage());
    });
    expect(fake.launches).toBe(2);
  });

  it('묶음 안에서 못 띄웠으면 다음 파일에 다시 띄우지 않고 같은 안내', async () => {
    fake.fail = true;
    await withBrowserSession(async () => {
      await expect(pagesToPdf(onePage())).rejects.toThrow(BROWSER_BLOCKED);
      const tries = fake.launches;
      await expect(pagesToPdf(onePage())).rejects.toThrow(BROWSER_BLOCKED);
      expect(fake.launches).toBe(tries);
    });
  });

  it('한글 문서 셋 인쇄·합본도 브라우저를 한 번만 띄운다', async () => {
    const files = ['가', '나', '다'].map((n) => { const p = join(dir, `${n}.hwpx`); copyFileSync(sample('4-보고서_디지털 행정 혁신 추진계획.hwpx'), p); return p; });
    const printed = await printFiles({ files, printer: '가짜-프린터' }, new AbortController().signal);
    expect(printed.queued).toBe(3);
    expect(fake.launches).toBe(1);
    expect(fake.closes).toBe(1);
    fake.launches = 0;
    const r = await bundlePdf({ paths: files, output_path: join(dir, '합본.pdf') }, new AbortController().signal);
    expect(r.page_count).toBe(3);
    expect(fake.launches).toBe(1);
  }, 60_000);
});

/** 61차 L: 한글 → PDF 에서 브라우저 탓 실패(띄우지 못함·찍다 멈춤)도 rhwp 대체 길로 넘겨 한 번 더 기다린 뒤 같은 오류였고,
 *  기관 정책으로 띄우지 못한 PC 에 "Edge·Chrome 을 설치하세요"라고 알렸다. 브라우저는 가짜(띄우기·쪽 찍기를 고른 대로 실패) */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { join } from 'node:path';

const fake = vi.hoisted(() => ({ launches: 0, mode: 'launch-fail' as 'launch-fail' | 'print-fail' }));
vi.mock('puppeteer-core', () => ({
  default: {
    launch: async () => {
      fake.launches++;
      if (fake.mode === 'launch-fail') throw new Error('Failed to launch the browser process! spawn EACCES');
      const page = {
        setJavaScriptEnabled: async () => undefined,
        setRequestInterception: async () => undefined,
        on: () => undefined,
        // 띄울 때 그려 보기(샌드박스 확인)는 되고, 쪽 SVG 를 넣으면 렌더러가 죽는다
        setContent: async (html: string) => { if (html.includes('<svg')) throw new Error('Protocol error (Page.setContent): Target closed'); },
        pdf: async () => new Uint8Array(),
        close: async () => undefined,
      };
      return { newPage: async () => page, close: async () => undefined, connected: true };
    },
  },
}));
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
process.env.PUPPETEER_EXECUTABLE_PATH = process.execPath;

import { tempDir } from './tmp-dirs.js';
import { sample } from './doc-helpers.js';
import { exportPdf } from '../src/core/export/index.js';
import { BROWSER_BLOCKED, BROWSER_FAILED, findBrowsers, NO_BROWSER } from '../src/core/export/chromium.js';
import { toUserError } from '../src/core/errors.js';
import { logger } from '../src/infra/logger.js';

const dir = tempDir('kordoc-r61-pdf-');
const src = sample('4-보고서_디지털 행정 혁신 추진계획.hwpx');
beforeEach(() => { fake.launches = 0; });

describe('61차: 브라우저 탓 실패는 rhwp 대체 길로 넘기지 않는다', () => {
  it('깔린 브라우저를 하나도 띄우지 못하면 설치 안내가 아니라 띄우지 못했다고, 한 번만 시도', async () => {
    fake.mode = 'launch-fail';
    const warn = vi.spyOn(logger, 'warn');
    await expect(exportPdf({ path: src, output_path: join(dir, '막힘.pdf') }, new AbortController().signal)).rejects.toThrow(BROWSER_BLOCKED);
    // 후보마다 샌드박스 켜고·끄고 한 번씩 (rhwp 대체 길에서 같은 띄우기를 되풀이하지 않는다)
    expect(fake.launches).toBe(findBrowsers().length * 2);
    expect(warn.mock.calls.some(([m]) => /rhwp/.test(String(m)))).toBe(false);
    warn.mockRestore();
  }, 60_000);

  it('쪽을 찍다 브라우저가 멈추면 그렇다고 알리고 rhwp 로 다시 그리지 않는다', async () => {
    fake.mode = 'print-fail';
    await expect(exportPdf({ path: src, output_path: join(dir, '멈춤.pdf') }, new AbortController().signal)).rejects.toThrow(BROWSER_FAILED);
    expect(fake.launches).toBe(1);
  }, 60_000);

  it('브라우저를 띄우지 못한 영어 원문은 설치 안내로 바꾸지 않는다 (없을 때만 설치 안내)', () => {
    expect((toUserError(new Error('Failed to launch the browser process!')) as Error).message).toBe(BROWSER_BLOCKED);
    expect((toUserError(new Error('Could not find Chrome (ver. 120)')) as Error).message).toBe(NO_BROWSER);
  });
});

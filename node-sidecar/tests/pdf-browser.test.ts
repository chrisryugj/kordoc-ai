/** 글·워드 문서 PDF 도 한글 PDF 와 같은 브라우저 고르기로 — 첫 후보를 못 띄우는 PC 에서도 다음 브라우저로 만든다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';
import { findBrowsers } from '../src/core/export/chromium.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
const prev = process.env.PUPPETEER_EXECUTABLE_PATH;
beforeAll(() => { env = setupEnv(); });
afterAll(() => { if (prev === undefined) delete process.env.PUPPETEER_EXECUTABLE_PATH; else process.env.PUPPETEER_EXECUTABLE_PATH = prev; });

describe('글 문서 PDF 의 브라우저', () => {
  // 띄우지 못하는 실행 파일을 첫 후보로 (기관 정책이 머리 없는 실행을 막은 Edge 와 같은 꼴). 진짜 브라우저가 없는 PC 에서는 건너뛴다
  it.skipIf(process.platform === 'win32' || !existsSync('/usr/bin/false') || !findBrowsers().length)('첫 후보를 못 띄우면 다음 브라우저로 PDF 를 만든다 (kordoc 은 첫 후보 하나만 썼다)', async () => {
    process.env.PUPPETEER_EXECUTABLE_PATH = '/usr/bin/false';
    const txt = join(env.work, '명단.txt');
    writeFileSync(txt, '홍길동\n김하나\n');
    const r = await call('export_pdf', { path: txt, output_path: join(env.out, '명단.pdf') });
    expect(readFileSync(r.output_path).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(r.warnings).toBeUndefined();
  }, 120_000);
});

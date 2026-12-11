/** 61차 L: 인쇄의 PDF 만들기가 파일 단계 밖에서 쪽 진행(n쪽/0)을 내어 화면의 "파일 n/m" 표시를 덮었다.
 *  PDF 만들기는 가짜(쪽 진행만 내고 작은 PDF), 인쇄 명령(lp)도 가짜다: 실제 프린터에는 보내지 않는다 */

import { describe, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { tempDir } from './tmp-dirs.js';

vi.mock('node:child_process', async (orig) => {
  const actual = await orig<typeof import('node:child_process')>();
  const fake = ((..._a: unknown[]) => { throw new Error('콜백 꼴은 쓰지 않음'); }) as unknown as typeof actual.execFile;
  (fake as unknown as Record<symbol, unknown>)[promisify.custom] = async (cmd: string) => {
    if (cmd !== 'lp' && !/powershell/i.test(cmd)) throw new Error(`예상 밖 명령 ${cmd}`);
    return { stdout: 'request id is fake-1 (1 file(s))\n', stderr: '' };
  };
  return { ...actual, execFile: fake, default: { ...actual, execFile: fake } };
});
vi.mock('../src/core/export/index.js', async () => {
  const { sendProgress } = await vi.importActual<typeof import('../src/infra/progress.js')>('../src/infra/progress.js');
  const { PDFDocument } = await import('pdf-lib');
  return {
    // 진짜 docToPdf 처럼 20쪽마다 쪽 진행을 낸다
    docToPdf: async () => {
      for (const n of [20, 40]) sendProgress({ current: n, total: 0, message: `PDF 만드는 중 (${n}쪽)` });
      const d = await PDFDocument.create();
      d.addPage([200, 200]);
      return d.save();
    },
  };
});

const base = tempDir('kordoc-r61-print-');
process.env.KORDOC_AI_DATA_DIR = join(base, 'appdata');

import { muteNotifications, progressSink } from '../src/infra/progress.js';
import { printFiles } from '../src/core/print/index.js';
import type { ProgressData } from '../src/types/index.js';

describe('61차: 인쇄 진행은 파일 수를 지킨다', () => {
  it('PDF 만드는 쪽 진행은 파일 단계에 글로만 붙고, 진행 비율은 늘기만 한다', async () => {
    muteNotifications();
    const files = ['가.hwpx', '나.hwpx', '다.hwpx'].map((n) => { const p = join(base, n); writeFileSync(p, 'PK'); return p; });
    const seen: ProgressData[] = [];
    const r = await progressSink.run((d) => seen.push(d), () => printFiles({ files, printer: '가짜-프린터' }, new AbortController().signal));
    expect(r.queued).toBe(3);
    expect(seen.every((d) => d.total === 3), seen.map((d) => `${d.current}/${d.total}`).join(' ')).toBe(true);
    for (let i = 1; i < seen.length; i++) expect(seen[i].current).toBeGreaterThanOrEqual(seen[i - 1].current);
    expect(seen.some((d) => /나\.hwpx 프린터로 보내는 중 \(2\/3\) · PDF 만드는 중 \(40쪽\)/.test(d.message))).toBe(true);
  });
});

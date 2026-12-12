import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { toHwpxBatch } from '../src/core/to-hwpx/index.js';
import { muteNotifications, progressSink } from '../src/infra/progress.js';
import type { ProgressData } from '../src/types/index.js';
import { sample, setupEnv } from './doc-helpers.js';

muteNotifications();

describe('63차 한글로 바꾸기 일괄: 쪽 진행', () => {
  it('여러 쪽 PDF 는 파일 단계 안에서 "읽는 중 n/m쪽" 을 낸다 (파일 수는 그대로)', async () => {
    const { work } = setupEnv();
    // 예제 공문 PDF 첫 쪽을 다섯 번 이어 붙인 다섯 쪽 문서
    const src = await PDFDocument.load(readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.pdf')));
    const pdf = await PDFDocument.create();
    for (let i = 0; i < 5; i++) pdf.addPage((await pdf.copyPages(src, [0]))[0]);
    const path = join(work, 'pages.pdf');
    writeFileSync(path, await pdf.save());
    const seen: ProgressData[] = [];
    const r = await progressSink.run((d) => { seen.push(d); }, () => toHwpxBatch({ paths: [path], preset: 'auto' }, new AbortController().signal));
    expect(r.results[0].error).toBeUndefined();
    const pages = seen.filter((d) => /읽는 중 \d+\/5쪽/.test(d.message));
    expect(pages.length).toBeGreaterThanOrEqual(5);
    // 쪽 진행은 파일 단계 글에 덧붙고, 수는 파일 수 그대로
    expect(pages.every((d) => d.total === 1 && d.current === 0 && d.message.startsWith('pages.pdf 한글로 바꾸는 중'))).toBe(true);
  });
});

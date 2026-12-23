/** PDF 가리기와 두 줄 주소 — 주소 칸이 "서울특별시 광진구 자양로 117 (자양동, 광진아파트)" / "101동 1004호" 두 줄이면, 쪽 글에서는 줄바꿈으로
 *  갈려 괄호 뒤 상세주소를 찾지 못하고 둘째 줄의 동·호가 가린 PDF 에 그대로 보였다(1곳 가림, 남은 곳 0). 한글·글 파일 사본은 3회차에 고쳤다 (r97 4회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { redactPdf } from '../src/core/redact/pdf.js';
import { DEFAULT_REDACT_RULES } from 'kordoc';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

/** 한글이 읽히는 PDF: 시험 글꼴에 한글 글리프가 없어, 한글 글자마다 영문 글리프 하나를 주고 그 글꼴의 글자 대응표(ToUnicode)를 한글로 돌린다
 *  (쪽 그림에는 영문으로 보이고 글자층은 한글로 읽힌다) */
async function hangulPdf(rows: Array<[number, number, string]>): Promise<Uint8Array> {
  const { PDFDict, PDFDocument, PDFName, StandardFonts } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const latin = await pdf.embedFont(StandardFonts.Helvetica);
  const hangul = await pdf.embedFont(StandardFonts.Helvetica);
  const glyphs = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const map = new Map<string, string>();
  for (const [x0, y, text] of rows) {
    let x = x0;
    for (const run of text.match(/[가-힣]+|[^가-힣]+/g) ?? []) {
      const isHangul = /[가-힣]/.test(run);
      const drawn = isHangul ? [...run].map((c) => { if (!map.has(c)) map.set(c, glyphs[map.size]); return map.get(c)!; }).join('') : run;
      const font = isHangul ? hangul : latin;
      page.drawText(drawn, { x, y, size: 11, font });
      x += font.widthOfTextAtSize(drawn, 11);
    }
  }
  if (map.size > glyphs.length) throw new Error('한글 글자가 너무 많다');
  // 표 선 (세 줄 세 칸)
  for (const y of [760, 712, 662, 612]) page.drawLine({ start: { x: 40, y }, end: { x: 560, y }, thickness: 0.7 });
  for (const x of [40, 140, 460, 560]) page.drawLine({ start: { x, y: 760 }, end: { x, y: 612 }, thickness: 0.7 });
  await pdf.flush();
  const hex = (c: string) => c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
  const chars = [...map].map(([han, g]) => `<${g.charCodeAt(0).toString(16).toUpperCase()}> <${hex(han)}>`).join(' ');
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange ${map.size} beginbfchar ${chars} endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
  pdf.context.lookup(hangul.ref, PDFDict).set(PDFName.of('ToUnicode'), pdf.context.register(pdf.context.stream(cmap)));
  return pdf.save();
}

const ROWS: Array<[number, number, string]> = [
  [50, 780, '입주자 명부'],
  [50, 740, '홍길동'], [150, 740, '서울특별시 광진구 자양로 117 (자양동, 광진아파트)'], [150, 726, '101동 1004호'], [470, 740, '세대주'],
  [50, 690, '김가온'], [150, 690, '서울특별시 광진구 자양로 117,'], [150, 676, '102동 1005호'], [470, 690, '세대원'],
  [50, 640, '회의실'], [150, 640, '서울특별시 광진구 능동로 120 (능동)'], [150, 626, '3층 대회의실'], [470, 640, '2호 안건 심의'],
];

describe('PDF: 괄호로 끝난 주소 다음 줄의 동·호', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  it('시험 전제: 글자층이 한글로 읽힌다', async () => {
    const read = await parse(Buffer.from(await hangulPdf(ROWS)));
    if (!read.success) throw new Error(read.error);
    expect(read.markdown).toContain('(자양동, 광진아파트)<br>101동 1004호');
  });

  it('둘째 줄의 동·호까지 가린다', async () => {
    const bytes = await hangulPdf(ROWS);
    const r = await redactPdf(bytes, { rules: [...DEFAULT_REDACT_RULES, 'address'], keep: () => false, dryRun: true });
    const masked = r.hits.map((h) => h.masked.replace(/\s+/g, ' ')).join(' / ');
    // 주소 셋, 앞 둘은 동·호까지 한 곳으로
    expect(r.hits.filter((h) => h.rule === 'address')).toHaveLength(3);
    expect(masked).toContain('(●●●, ●●●●●) ●●●● ●●●●●');
    expect(masked).toContain('●●● ●●●, ●●●● ●●●●●');
    // 주소 다음 줄의 다른 글("3층 대회의실")은 그대로
    expect(r.hits[2].masked).toBe('서울특별시 광진구 ●●● ●●● (●●)');
    expect([r.residual, r.notes]).toEqual([0, []]);
  }, 120_000);

  it('가린 PDF 를 만들 때도 같은 수로 센다', async () => {
    const src = join(env.work, '입주자 명부.pdf');
    writeFileSync(src, await hangulPdf(ROWS));
    const r = await call('redact', { path: src, rules: ['address'] });
    expect(r.output_path).toMatch(/_가림\.pdf$/);
    expect(r.total).toBe(3);
    expect(r.hits[0].samples.map((x: string) => x.replace(/\s+/g, ' '))).toContain('서울특별시 광진구 ●●● ●●● (●●●, ●●●●●) ●●●● ●●●●●');
    expect(readFileSync(r.output_path).length).toBeGreaterThan(1000);
  }, 120_000);
});

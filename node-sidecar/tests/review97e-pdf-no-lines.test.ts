/** 선 없는 표 PDF 의 헛알림 — 표 선이 없는 명부 PDF 는 문서 전체 글과 쪽 글의 줄 차례가 달라(칸 안 두 줄 주소의 둘째 줄이 옆 칸 글 뒤로 간다),
 *  문서 전체 글 "… 자양로 117, 세대원⏎102동 1005호" 에서 옆 칸 글 "세대원" 을 건물 이름으로 묶어 한 주소로 찾았다. 그 글은 쪽 글에 없어,
 *  쪽 글에서 이미 같은 주소를 찾아 가렸는데도 "문서 글에서 찾은 1곳은 쪽에서 자리를 찾지 못해 가리지 못했습니다" 와 남은 곳 1 을 알렸다 (r97 5회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { setupEnv } from './doc-helpers.js';
import { redactPdf } from '../src/core/redact/pdf.js';
import { redactMarkdown } from '../src/core/redact/rules.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

/** 한글이 읽히는 PDF: 시험 글꼴에 한글 글리프가 없어, 한글 글자마다 영문 글리프 하나를 주고 그 글꼴의 글자 대응표(ToUnicode)를 한글로 돌린다
 *  (쪽 그림에는 영문으로 보이고 글자층은 한글로 읽힌다) */
async function hangulPdf(rows: Array<[number, number, string]>, lined: boolean): Promise<Uint8Array> {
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
  if (lined) for (const y of [760, 712, 662, 612]) page.drawLine({ start: { x: 40, y }, end: { x: 560, y }, thickness: 0.7 });
  if (lined) for (const x of [40, 140, 460, 560]) page.drawLine({ start: { x, y: 760 }, end: { x, y: 612 }, thickness: 0.7 });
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

describe('선 없는 표 PDF: 가린 곳을 가리지 못했다고 알리지 않는다', () => {
  beforeAll(() => { setupEnv(); });

  it.each([true, false])('표 선 %s', async (lined) => {
    const bytes = await hangulPdf(ROWS, lined);
    const r = await redactPdf(bytes, { rules: ['address'], keep: () => false, dryRun: true });
    expect(r.hits.filter((h) => h.rule === 'address')).toHaveLength(3);
    expect([r.residual, r.notes]).toEqual([0, []]);
  }, 120_000);

  // 선 없는 표의 글 차례는 엔진 판마다 다르다(4.26.16 부터 열마다 읽는다). 헛알림이 나던 차례의 글은 규칙에 바로 넣어 본다
  it('다음 줄의 동·호와 옆 칸 글을 한 주소로 묶지 않는다', () => {
    const r = redactMarkdown('김가온 서울특별시 광진구 자양로 117, 세대원\n102동 1005호 회의실', { rules: ['address'] });
    expect(r.hits.length).toBeGreaterThan(0);
    expect(r.text).toContain('세대원');
  });
});

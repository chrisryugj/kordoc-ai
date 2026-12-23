/** 전각 숫자(０-９)·전각 줄표(－)로 쓴 번호가 줄표 자리에서 줄이 바뀐 꼴 — PDF 가리기와 한글 사본의 남은 곳 세기가 쓰는
 *  끊긴 곳 붙이기(tighten·joinBroken)가 반각 숫자·줄표만 보아, PDF 글자층이 전각으로 읽히는 "０１０-１２３４" / "-５６７８" 이
 *  "0곳" 으로 나가고 가린 사본에 그대로 남았다 (r97 2회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'kordoc';
import { countRead, joinBroken, redactText, tighten } from '../src/core/redact/rules.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

/** 반각 숫자를 전각으로, dash 면 줄표도 */
const wide = (s: string, dash = false) => s.replace(dash ? /[0-9-]/g : /[0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
const RULES = ['rrn', 'phone'] as const;

describe('끊긴 곳 붙이기: 전각 숫자·전각 줄표', () => {
  it('반각으로 쓴 같은 글과 같은 자리를 붙인다', () => {
    const samples = [
      '010-1234-\n5678', '900101-\r\n1234567', '900101\n- 1234567', '010-1234\n- 5678', '010 - 1234 - 5678', 'hong @ gaon.example',
      // 붙이지 않는 꼴: 목록 항목, 줄표 뒤가 숫자가 아닌 글
      '총 인원 900101\n- 1234567명 참석', '- 3 건 접수', '가 - 나 구간', '접수 3건 - 처리 2건',
    ];
    for (const s of samples) {
      for (const dash of [false, true]) {
        const t = tighten(wide(s, dash), true);
        expect(t.text, `${s} ${dash}`).toBe(wide(tighten(s, true).text, dash));
        expect(t.at, `${s} ${dash}`).toEqual(tighten(s, true).at);
      }
    }
    // 줄을 넘지 않는 호출은 줄바꿈을 그대로 둔다
    expect(tighten(wide('010-1234-\n5678')).text).toBe(wide('010-1234-\n5678'));
  });

  it('붙인 글에서 찾은 자리를 원래 글 자리로 되돌린다 (앞에 두 칸짜리 글자·띄어쓰기가 섞여도)', () => {
    for (const dash of [false, true]) {
      const number = wide('010-1234-\n  5678', dash);
      const text = `😀 담당 홍길동 hong @ gaon.example\n연락처 ${number} 끝`;
      const t = tighten(text, true);
      const hits = redactText(t.text, { rules: ['phone'] }).hits;
      expect(hits.length).toBe(1);
      const from = t.at[hits[0].index];
      const to = t.at[hits[0].index + hits[0].length - 1] + 1;
      expect(text.slice(from, to)).toBe(number);
    }
  });

  it('표 칸 안 줄바꿈(<br>)으로 끊긴 번호', () => {
    for (const dash of [false, true]) {
      expect(redactText(joinBroken(`| 홍길동 | ${wide('010-1234-', dash)}<br>${wide('5678')} |`), { rules: ['phone'] }).hits.length, String(dash)).toBe(1);
      expect(redactText(joinBroken(`| 홍길동 | ${wide('900101')}<br>${wide('-1234567', dash)} |`), { rules: ['rrn'] }).hits.length, String(dash)).toBe(1);
      expect(countRead(`연락처 ${wide('010-1234-', dash)}\n${wide('5678')}`, RULES, () => false)).toBe(1);
    }
    // 숫자가 아닌 칸은 그대로
    const plain = '| 구분 | 가<br>나 | 2026. 10. 1.<br>(목) |';
    expect(joinBroken(plain)).toBe(plain);
  });
});

describe('전각 번호가 줄표 자리에서 끊긴 문서', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  /** 번호가 줄표 자리에서 줄이 바뀐 PDF. mode 가 half 가 아니면 숫자·줄표를 그리는 글꼴의 글자 대응표(ToUnicode)를 전각으로 돌려
   *  글자층이 전각 숫자(widedash 면 줄표도)로 읽히게 한다 (시험 글꼴에 전각 글리프가 없어서. 쪽 그림에는 반각으로 보인다) */
  async function brokenPdf(name: string, mode: 'half' | 'wide' | 'widedash'): Promise<string> {
    const { PDFDict, PDFDocument, PDFName, StandardFonts } = await import('pdf-lib');
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const digits = await pdf.embedFont(StandardFonts.Helvetica);
    const put = (text: string, x: number, y: number, f = font) => page.drawText(text, { x, y, size: 12, font: f });
    put('Contact list of the autumn sports event of the province', 50, 780);
    // 줄표가 다음 줄 첫머리로 간 꼴, 줄 사이가 먼 꼴
    put('Kim', 50, 700); put('010-1234', 200, 700, digits); put('-5678', 200, 684, digits);
    put('Park', 50, 600); put('900101-', 200, 600, digits); put('1234567', 200, 570, digits);
    await pdf.flush();
    if (mode !== 'half') {
      const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <2D> <${mode === 'widedash' ? 'FF0D' : '002D'}> endbfchar 1 beginbfrange <30> <39> <FF10> endbfrange endcmap CMapName currentdict /CMap defineresource pop end end`;
      pdf.context.lookup(digits.ref, PDFDict).set(PDFName.of('ToUnicode'), pdf.context.register(pdf.context.stream(cmap)));
    }
    const path = join(env.work, name);
    writeFileSync(path, await pdf.save());
    return path;
  }

  it('PDF: 전각 숫자로 읽히는 끊긴 번호도 반각처럼 찾아 가린다 ("0곳" 으로 나가던 것)', async () => {
    for (const mode of ['half', 'wide', 'widedash'] as const) {
      const src = await brokenPdf(`끊긴 번호 ${mode}.pdf`, mode);
      // 글자층이 실제로 전각으로 읽히는지 (시험 전제)
      const read = await parse(readFileSync(src));
      if (!read.success) throw new Error(read.error);
      expect(/[０-９]/.test(read.markdown), mode).toBe(mode !== 'half');
      expect(read.markdown.includes('－'), mode).toBe(mode === 'widedash');
      const dry = await call('redact', { path: src, rules: [...RULES], dry_run: true });
      expect(dry.hits.find((h: { rule: string }) => h.rule === 'phone')?.count, mode).toBe(1);
      expect(dry.hits.find((h: { rule: string }) => h.rule === 'rrn')?.count, mode).toBe(1);
      const r = await call('redact', { path: src, rules: [...RULES] });
      expect(r.output_path, mode).toMatch(/_가림\.pdf$/);
      expect(r.total, mode).toBe(2);
    }
  }, 120_000);
});

/** 보안·손질·취합 — redact(서식 보존·잔존 재검사·결과에 원문 없음)·redact_batch·seal·patch_document·validate_hwpx·collect·write/read */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { markdownToHwpx, parse, redactMarkdown } from 'kordoc';
import { call, makePng, sample, setupEnv, SAMPLES } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const CLAIM = sample('3-민원서류_정보공개 청구서.hwpx');
const LETTER_PDF = sample('1-받은공문_도민체육대회 참가 협조 요청.pdf');
const FORMS = ['총무과', '기획예산과', '민원봉사과', '복지정책과', '도시계획과'].map((d) => sample(`취합/교육수요조사서_${d}.hwpx`));
let env: ReturnType<typeof setupEnv>;
/** 원본에 든 개인정보 원문 (검사용 — 결과·파일에 나오면 실패) */
let raw: string[] = [];

beforeAll(async () => {
  env = setupEnv();
  const r = await parse(readFileSync(CLAIM));
  if (!r.success) throw new Error(r.error);
  raw = redactMarkdown(r.markdown).hits.map((h) => r.markdown.slice(h.index, h.index + h.length));
});

/** 글자 읽기 모델을 넣을 수 없는 폐쇄망 PC 에서 돌린다: 모델 캐시 자리가 폴더가 아니고 내려받기 막힘.
 *  (빈 폴더면 66차부터 설치본의 모델로 채운다) 엔진은 이때 실패 대신 경고만 남기고 글자층 결과(그림이면 빈 글)를 돌려준다 */
async function withoutOcrModels<T>(run: () => Promise<T>): Promise<T> {
  const empty = join(env.base, 'no-models');
  writeFileSync(empty, 'x');
  const prev = { cache: process.env.KORDOC_MODEL_CACHE, offline: process.env.KORDOC_OFFLINE };
  process.env.KORDOC_MODEL_CACHE = empty;
  process.env.KORDOC_OFFLINE = '1';
  try {
    return await run();
  } finally {
    if (prev.cache === undefined) delete process.env.KORDOC_MODEL_CACHE; else process.env.KORDOC_MODEL_CACHE = prev.cache;
    if (prev.offline === undefined) delete process.env.KORDOC_OFFLINE; else process.env.KORDOC_OFFLINE = prev.offline;
  }
}

/** 글자층을 믿을 수 없는 두 쪽 PDF (쪽 그림에는 두 쪽 모두 주민등록번호·전화번호가 그대로 보인다).
 *  1쪽: 본문 글꼴의 글자 대응표(ToUnicode)가 사설 영역(PUA)을 가리켜 뽑은 글이 깨진다 (대응표 없는 글꼴을 뽑을 때처럼).
 *  2쪽: 본문 글자를 곡선으로 그렸다 (머리글만 글자층) */
async function brokenLayerPdf(name: string): Promise<string> {
  const { PDFDict, PDFDocument, PDFName, StandardFonts, rgb } = await import('pdf-lib');
  const fontkit = (await import('@pdf-lib/fontkit')).default;
  const pdf = await PDFDocument.create();
  const head = await pdf.embedFont(StandardFonts.Helvetica);
  const body = await pdf.embedFont(StandardFonts.Helvetica);
  const title = 'Application form for the autumn sports event';
  const lines = ['Applicant resident number 900101-1234567', 'Phone of the applicant 010-2345-6789', 'Address book record for the applicant above'];
  // 줄 사이를 넓게: 글자 읽기가 줄마다 한 덩이로 읽는다 (여러 줄 덩이는 줄 자리를 어림잡아 칠하고 다시 읽어 마저 칠한다)
  const y = (k: number) => 700 - 120 * k;
  const broken = pdf.addPage([595, 842]);
  broken.drawText(title, { x: 50, y: 780, size: 14, font: head });
  lines.forEach((t, k) => broken.drawText(t, { x: 50, y: y(k), size: 16, font: body }));
  const curves = pdf.addPage([595, 842]);
  curves.drawText(title, { x: 50, y: 780, size: 14, font: head });
  // 글자 윤곽선은 시험 글꼴(Liberation Sans, OFL: tests/fixtures/fonts)에서. 글꼴 좌표는 위가 + 라 SVG 좌표로 뒤집어 넣는다 (fontkit Path 의 scale).
  // kordoc 4.24.82 가 pdfjs-dist 를 빼서 그 안의 표준 글꼴을 더는 못 쓴다. @pdf-lib/fontkit 은 CFF(OTF) 윤곽선을 못 읽어 TTF 여야 한다
  const face = fontkit.create(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fonts', 'LiberationSans-Regular.ttf')));
  lines.forEach((t, k) => {
    const run = face.layout(t);
    const s = 16 / face.unitsPerEm;
    let x = 50;
    run.glyphs.forEach((g, i) => {
      const d = (g.path as unknown as { scale(sx: number, sy: number): { toSVG(): string } }).scale(1, -1).toSVG();
      if (d) curves.drawSvgPath(d, { x, y: y(k), scale: s, color: rgb(0, 0, 0) });
      x += run.positions[i].xAdvance * s;
    });
  });
  await pdf.flush();
  // 1쪽 본문 글꼴의 글자 대응표: 코드 c → U+E000+c (사설 영역)
  const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfrange <00> <FF> <E000> endbfrange endcmap CMapName currentdict /CMap defineresource pop end end';
  pdf.context.lookup(body.ref, PDFDict).set(PDFName.of('ToUnicode'), pdf.context.register(pdf.context.stream(cmap)));
  const path = join(env.work, name);
  writeFileSync(path, await pdf.save());
  return path;
}

describe('redact', () => {
  it('HWPX — 서식 보존 마스킹, 잔존 0, 결과·파일에 원문 없음', async () => {
    expect(raw.length).toBeGreaterThanOrEqual(4);
    const r = await call('redact', { path: CLAIM });
    expect(r.preserved).toBe(true);
    expect(r.residual).toBe(0);
    expect(r.total).toBeGreaterThanOrEqual(raw.length);
    expect(r.hits.map((h: { rule: string }) => h.rule)).toEqual(expect.arrayContaining(['rrn', 'phone']));
    const json = JSON.stringify(r);
    for (const v of raw) expect(json).not.toContain(v);
    expect(r.output_path).toMatch(/_가림\.hwpx$/);
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    for (const v of raw) expect(back.markdown).not.toContain(v);
    expect(redactMarkdown(back.markdown).hits).toHaveLength(0);
  });

  it('HWP: 강제 줄바꿈으로 끊긴 주민번호가 남으면 남은 곳으로 센다 ("남은 곳 0" 으로 나가던 것)', async () => {
    const { hwpxToHwp } = await import('kordoc');
    const zip = await JSZip.loadAsync(await markdownToHwpx('# 확인서\n\nBODYLINE\n\n연락처 010-1234-5678\n'));
    const sec = (await zip.file('Contents/section0.xml')!.async('string')).replace('<hp:t>BODYLINE</hp:t>', '<hp:t>신청인 주민등록번호 900101-<hp:lineBreak/>1234567</hp:t>');
    zip.file('Contents/section0.xml', sec);
    const conv = await hwpxToHwp(await zip.generateAsync({ type: 'nodebuffer' }));
    const dir = join(env.work, 'hwp-break');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '확인서.hwp');
    writeFileSync(src, Buffer.from((conv as { data?: Uint8Array }).data ?? (conv as unknown as Uint8Array)));
    const r = await call('redact', { path: src, rules: ['rrn', 'phone'] });
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    // 끊긴 번호가 사본에 남아 있으면(엔진이 못 가림) 남은 곳이 0 이 아니어야 한다
    if (/900101-?\s*(?:<br\s*\/?>)?\s*1234567/.test(back.markdown.replace(/\n/g, ' '))) expect(r.residual).toBeGreaterThan(0);
    expect(back.markdown).not.toContain('010-1234-5678');
  });

  it('미리보기(dry_run) — 파일 없음, 마스크 문자', async () => {
    const r = await call('redact', { path: CLAIM, dry_run: true, mask_char: '*' });
    expect(r.output_path).toBeUndefined();
    expect(r.hits.flatMap((h: { samples: string[] }) => h.samples).join('')).toContain('*');
  });

  it('output_dir — 그 폴더에 <이름>_공개용 사본, 같은 이름은 (2) (화면 공개용 사본)', async () => {
    const dir = join(env.base, '공개용 폴더');
    const a = await call('redact', { path: CLAIM, output_dir: dir });
    expect(a.output_path).toBe(join(dir, '3-민원서류_정보공개 청구서_공개용.hwpx'));
    const b = await call('redact', { path: CLAIM, output_dir: dir });
    expect(b.output_path).toBe(join(dir, '3-민원서류_정보공개 청구서_공개용 (2).hwpx'));
    expect(existsSync(a.output_path) && existsSync(b.output_path)).toBe(true);
  });

  it('문서에서 가린 이름이 파일 이름에도 있으면 사본 이름에서도 가린다', async () => {
    const dir = join(env.base, '이름 가림');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '홍길동_민원처리.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx('# 민원 처리\n\n신청인 홍길동 (주민등록번호 900101-1234567)\n')));
    // 이름 규칙은 기본에 없다: 켰을 때만 이름을 가린다 (끈 채면 문서·파일 이름 모두 그대로)
    const r = await call('redact', { path: src, output_dir: join(dir, '결과'), rules: ['rrn', 'name'] });
    expect(r.output_path).toBeTruthy();
    expect(r.output_path).not.toContain('홍길동');
    expect(r.output_path).toMatch(/●●●_민원처리_[^\\/]+\.hwpx$/);
    expect(existsSync(r.output_path)).toBe(true);
    // 주소·번호를 조각내 파일 이름의 흔한 낱말(광진구·010)까지 가리지 않는다
    const addr = join(dir, '광진구_010_회의록.hwpx');
    writeFileSync(addr, Buffer.from(await markdownToHwpx('# 회의록\n\n주소: 서울특별시 광진구 자양로 12, 3층\n\n연락처 010 1234 5678\n')));
    const a = await call('redact', { path: addr, output_dir: join(dir, '결과') });
    expect(a.output_path).toMatch(/광진구_010_회의록[^\\/]*\.hwpx$/);
  }, 60_000);

  it('같은 원본을 둘이 동시에 가려도 사본 이름이 갈린다 (뒤 작업이 앞 사본을 덮거나 지우지 않게)', async () => {
    const dir = join(env.base, '동시 가림');
    const [a, b] = await Promise.all([call('redact', { path: CLAIM, output_dir: dir }), call('redact', { path: CLAIM, output_dir: dir })]);
    expect(a.output_path).not.toBe(b.output_path);
    for (const r of [a, b]) {
      const back = await parse(readFileSync(r.output_path));
      if (!back.success) throw new Error(back.error);
      for (const v of raw) expect(back.markdown).not.toContain(v);
    }
  }, 60_000);

  it('가릴 것이 없어 사본을 안 만들면 잡아 둔 빈 이름도 남지 않는다', async () => {
    const dir = join(env.base, '가릴 것 없음');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '안내문.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx('# 안내\n\n다음 주 회의는 3층 회의실에서 합니다.')));
    const r = await call('redact', { path: src });
    expect(r.output_path).toBeUndefined();
    expect(readdirSync(dir)).toEqual(['안내문.hwpx']);
  }, 60_000);

  it('PDF — 검은 상자를 칠한 쪽 그림 PDF, 글자층이 없어 원문을 뽑을 수 없다', async () => {
    const src = await parse(readFileSync(LETTER_PDF));
    if (!src.success) throw new Error(src.error);
    const rules = ['rrn', 'phone', 'email', 'card', 'account', 'passport', 'driver', 'brn', 'name', 'address'];
    // 엔진과 같은 규칙(kordoc + 놓친 주소 꼴: 발신 기관 주소 "가온시 도청로 1" 도 주소로 가린다)
    const { redactMarkdown: engineRules } = await import('../src/core/redact/rules.js');
    const originals = engineRules(src.markdown, { rules: rules as never }).hits.map((h) => src.markdown.slice(h.index, h.index + h.length));
    expect(originals.length).toBeGreaterThanOrEqual(2); // 전자우편·이름
    const r = await call('redact', { path: LETTER_PDF, rules });
    expect(r.preserved).toBe(false);
    expect(r.output_path).toMatch(/_가림\.pdf$/);
    expect(r.residual).toBe(0);
    expect(r.total).toBe(originals.length);
    const out = readFileSync(r.output_path);
    expect(out.subarray(0, 4).toString()).toBe('%PDF');
    // 쪽 수는 같고, 어느 쪽에서도 글을 뽑을 수 없다 (PDFium 글자층·kordoc 파싱 모두)
    const { openPdf } = await import('../src/core/render/pdfium.js');
    const doc = await openPdf(new Uint8Array(out));
    try {
      expect(doc.getPageCount()).toBe(src.pageCount ?? 1);
      for (let i = 0; i < doc.getPageCount(); i++) expect(doc.getPage(i).getText().trim()).toBe('');
    } finally {
      doc.destroy();
    }
    const back = await parse(out, { ocr: false });
    const text = back.success ? back.markdown : '';
    for (const v of [...originals, '가온도민 한마음']) expect(text).not.toContain(v);
    expect(out.toString('latin1')).not.toMatch(/gaon\.example/);
  });

  it('그림 — 한 쪽짜리 가림 PDF (스캔은 글자 읽기로 자리를 찾는다)', async () => {
    const png = join(env.work, '스캔.png');
    writeFileSync(png, await makePng(1200, 300, 'mail hong@gaon.example'));
    const r = await call('redact', { path: png, rules: ['email'] });
    if (r.unscanned) {
      // 글자 읽기 모델이 없는 PC: 가리지 못한 쪽을 숨기지 않고 알린다
      expect(r.residual).toBeGreaterThanOrEqual(r.unscanned);
    } else {
      expect(r.total).toBe(1);
      expect(r.output_path).toMatch(/스캔_가림\.pdf$/);
    }
    // 글자 읽기를 두 번(찾기·다시 검사) 돌려 전체 시험을 함께 돌리면 10초를 넘긴다 (옆 OCR 시험과 같은 한도)
  }, 60_000);

  it('PDF — 글자층이 있는 쪽에 붙은 그림 속 글자도 읽어 가린다 (못 읽으면 숨기지 않고 알린다)', async () => {
    const { PDFDocument, StandardFonts } = await import('pdf-lib');
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    page.drawText('contact lee@gaon.example for the schedule of the event', { x: 50, y: 760, size: 14, font: await pdf.embedFont(StandardFonts.Helvetica) });
    page.drawImage(await pdf.embedPng(await makePng(1200, 300, 'mail hong@gaon.example')), { x: 50, y: 500, width: 480, height: 120 });
    const src = join(env.work, '붙임 있는 안내.pdf');
    writeFileSync(src, await pdf.save());
    const r = await call('redact', { path: src, rules: ['email'] });
    expect(r.output_path).toMatch(/_가림\.pdf$/);
    if (r.notes?.some((n: string) => n.includes('읽지 못했습니다'))) {
      // 글자 읽기 모델이 없는 PC: 글자층만 가렸고, 그림은 못 봤다고 알린다
      expect(r.total).toBe(1);
      expect(r.residual).toBeGreaterThanOrEqual(1);
    } else {
      expect(r.total).toBe(2);
    }
  }, 60_000);

  it('PDF 양식 칸에 적어 넣은 개인정보 — 미리 찾기는 칸이 있다고 알리고, 가릴 때 칸 속 글자까지 읽어 가린다', async () => {
    const { PDFDocument, StandardFonts } = await import('pdf-lib');
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    page.drawText('Application form for the autumn sports event of the province', { x: 50, y: 780, size: 14, font: await pdf.embedFont(StandardFonts.Helvetica) });
    const field = pdf.getForm().createTextField('contact');
    field.setText('hong@gaon.example');
    field.addToPage(page, { x: 50, y: 600, width: 400, height: 40 });
    const src = join(env.work, '양식 신청서.pdf');
    writeFileSync(src, await pdf.save());
    // 글자층에는 칸의 값이 없다 → 미리 찾기는 0곳이지만 조용히 넘어가지 않는다
    const dry = await call('redact', { path: src, rules: ['email'], dry_run: true });
    expect(dry.total).toBe(0);
    expect(dry.residual).toBeGreaterThanOrEqual(1);
    expect(dry.notes?.join(' ')).toMatch(/양식 칸/);
    const r = await call('redact', { path: src, rules: ['email'] });
    if (r.notes?.some((n: string) => /읽지 못했습니다|확인하지 못했습니다/.test(n))) {
      // 글자 읽기 모델이 없는 PC: 가렸다고 하지 않고 사람이 보라고 알린다
      expect(r.residual).toBeGreaterThanOrEqual(1);
    } else {
      // 칸 속 전자우편을 읽어 칠했다 → 가린 사본이 있고, 찾은 곳에 든다
      expect(r.output_path).toMatch(/_가림\.pdf$/);
      expect(r.total).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(r)).not.toContain('hong@gaon');
    }
  }, 60_000);

  it('PDF 좁은 칸에서 줄표 자리에 줄이 바뀐 번호도 찾아 가린다 ("010-1234-" / "5678")', async () => {
    const { PDFDocument, StandardFonts } = await import('pdf-lib');
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const put = (text: string, x: number, y: number) => page.drawText(text, { x, y, size: 12, font });
    put('Contact list of the autumn sports event of the province', 50, 780);
    put('Kim', 50, 700); put('010-1234-', 200, 700); put('5678', 200, 684);
    put('Lee', 50, 650); put('010-9876-5432', 200, 650);
    put('Park', 50, 600); put('900101-', 200, 600); put('1234567', 200, 584);
    const src = join(env.work, '좁은 칸 명단.pdf');
    writeFileSync(src, await pdf.save());
    const dry = await call('redact', { path: src, rules: ['phone', 'rrn'], dry_run: true });
    expect(dry.hits.find((h: { rule: string }) => h.rule === 'phone')?.count).toBe(2);
    expect(dry.hits.find((h: { rule: string }) => h.rule === 'rrn')?.count).toBe(1);
    const r = await call('redact', { path: src, rules: ['phone', 'rrn'] });
    expect(r.output_path).toMatch(/_가림\.pdf$/);
    expect(r.total).toBe(3);
    // 견본에도 가린 모양만 (전화는 규칙대로 끝 네 자리가 남는다)
    expect(JSON.stringify(r)).not.toContain('1234');
  }, 60_000);

  it('PDF 글자층이 깨진 쪽(글꼴 대응표가 사설 영역)·글자를 곡선으로 그린 쪽도 쪽 그림의 글자를 읽어 가린다', async () => {
    const src = await brokenLayerPdf('글자층 깨진 신청서.pdf');
    const rules = ['rrn', 'phone'];
    const dry = await call('redact', { path: src, rules, dry_run: true });
    const r = await call('redact', { path: src, rules });
    if (r.notes?.some((n: string) => n.includes('읽지 못했습니다'))) {
      // 글자 읽기 모델이 없는 PC: 깨끗하다고 하지 않는다 (아래 시험이 모델 없는 PC 를 따로 본다)
      expect(r.residual).toBeGreaterThanOrEqual(2);
      return;
    }
    // 글자층으로는 하나도 안 걸린다. 두 쪽의 주민등록번호·전화번호를 쪽 그림에서 읽어 찾는다
    expect(dry.total).toBe(4);
    expect(r.total).toBe(4);
    expect(r.residual).toBe(0);
    expect(r.output_path).toMatch(/_가림\.pdf$/);
    // 가린 사본을 글자 읽기로 다시 읽어도 번호가 보이지 않는다
    const back = await parse(readFileSync(r.output_path), { ocr: 'force' });
    const text = back.success ? back.markdown : '';
    expect(text).toContain('Applicant');
    expect(text).not.toContain('1234567');
    expect(text).not.toMatch(/2345.?6789/);
  }, 60_000);

  it('글자 읽기 모델이 없는 PC(폐쇄망): 글자층을 믿을 수 없는 쪽은 "남은 곳 0"으로 내지 않는다', async () => {
    const src = await brokenLayerPdf('글자층 깨진 신청서 (모델 없음).pdf');
    const [dry, r] = await withoutOcrModels(async () => [
      await call('redact', { path: src, rules: ['rrn', 'phone'], dry_run: true }),
      await call('redact', { path: src, rules: ['rrn', 'phone'] }),
    ]);
    expect(dry.total).toBe(0);
    expect(dry.residual).toBeGreaterThanOrEqual(2);
    expect(dry.notes?.join(' ')).toMatch(/1, 2쪽.*읽지 못했습니다/);
    expect(r.residual).toBeGreaterThanOrEqual(2);
    expect(r.notes?.join(' ')).toMatch(/1, 2쪽.*읽지 못했습니다/);
  }, 60_000);

  it('엔진 경고: 가리지 못한 개체는 사람이 볼 곳으로 세고, 삽입 그림은 수만 넘긴다(그림 속 글자는 따로 읽는다)', async () => {
    const { blindSpots } = await import('../src/core/redact/index.js');
    const b = blindSpots([
      '삽입 그림 2개(BinData/image1.png, BinData/image2.jpg)는 화소 속 글자(스캔 문서 등)를 탐지하지 못합니다',
      '삽입 개체 1개(BinData/ole1.ole — OLE·EMF)는 가리지 못합니다',
    ]);
    expect(b).toMatchObject({ count: 1, pictures: 2 });
    expect(b.notes).toHaveLength(1);
    expect(blindSpots([])).toMatchObject({ count: 0, pictures: 0 });
    expect(blindSpots(undefined).notes).toEqual([]);
  });

  it('한글 문서 안 그림: 그림 속 글자에 개인정보가 보이면 알리고, 없으면(직인·표지) 조용하다', async () => {
    const withPicture = async (name: string, text: string) => {
      const doc = join(env.work, `${name}.hwpx`);
      writeFileSync(doc, Buffer.from(await markdownToHwpx('# 신청서\n\n신청인 가온 (인)\n\n문의: kim@gaon.example\n')));
      const img = join(env.work, `${name}.png`);
      writeFileSync(img, await makePng(1200, 300, text));
      const sealed = await call('seal', { path: doc, image_path: img, anchor: '(인)' });
      expect(sealed.placed).toBe(1);
      return sealed.output_path as string;
    };
    const clean = await call('redact', { path: await withPicture('직인', 'GAON CITY'), rules: ['email'] });
    // 본문과 첫 쪽 미리보기 글에서 한 번씩
    expect(clean.total).toBeGreaterThanOrEqual(1);
    // 글자 읽기 모델이 없는 PC 에서는 그림을 읽지 못했다고 알린다 (조용히 넘어가지 않는다)
    const noOcr = clean.notes?.some((n: string) => n.includes('읽지 못했습니다'));
    if (!noOcr) expect(clean).toMatchObject({ residual: 0, unscanned: 0 });
    expect(clean.notes?.some((n: string) => n.includes('개인정보로 보이는')) ?? false).toBe(false);

    const leak = await call('redact', { path: await withPicture('신분증', 'mail hong@gaon.example'), rules: ['email'] });
    // 그림 속 글자는 가린 곳에 넣지 않는다 (가리지 못했다)
    expect(leak.total).toBe(clean.total);
    expect(leak.residual).toBeGreaterThanOrEqual(1);
    expect(leak.notes?.join(' ')).toMatch(noOcr ? /읽지 못했습니다/ : /그림 1개에서 개인정보로 보이는 글자 1곳/);
    // 미리 찾아보기도 같은 안내를 낸다 (가릴 것이 본문에 없어도 그림은 본다)
    const dry = await call('redact', { path: await withPicture('신분증2', 'mail hong@gaon.example'), rules: ['email'], dry_run: true });
    expect(dry.notes?.length).toBeGreaterThanOrEqual(1);
  });

  it('글자 읽기 모델이 없는 PC(폐쇄망): 한글 문서 안 그림은 "글자 없는 그림"이 아니라 읽지 못한 그림으로 센다', async () => {
    const doc = join(env.work, '모델 없음 신청서.hwpx');
    writeFileSync(doc, Buffer.from(await markdownToHwpx('# 신청서\n\n신청인 가온 (인)\n\n문의: kim@gaon.example\n')));
    const img = join(env.work, '모델 없음 신분증.png');
    writeFileSync(img, await makePng(1200, 300, 'mail hong@gaon.example'));
    const sealed = await call('seal', { path: doc, image_path: img, anchor: '(인)' });
    expect(sealed.placed).toBe(1);
    const [dry, r] = await withoutOcrModels(async () => [
      await call('redact', { path: sealed.output_path, rules: ['email'], dry_run: true }),
      await call('redact', { path: sealed.output_path, rules: ['email'] }),
    ]);
    // 본문 전자우편은 가렸지만 그림 속 전자우편은 보지 못했다 → 남은 곳 0 이 아니다
    for (const x of [dry, r]) {
      expect(x.residual).toBeGreaterThanOrEqual(1);
      expect(x.unscanned).toBeGreaterThanOrEqual(1);
      expect(x.notes?.join(' ')).toMatch(/그림 1개는 글자를 읽지 못했습니다/);
    }
    expect(r.output_path).toMatch(/_가림\.hwpx$/);
  }, 60_000);

  it('그림 속 글자를 읽다 멈추면 그림을 보지 않은 "가림" 사본을 남기지 않는다', async () => {
    const doc = join(env.work, '멈춤 신청서.hwpx');
    writeFileSync(doc, Buffer.from(await markdownToHwpx('# 신청서\n\n신청인 가온 (인)\n\n확인 (서명)\n\n문의: kim@gaon.example\n')));
    const img = join(env.work, '멈춤.png');
    writeFileSync(img, await makePng(1200, 300, 'mail hong@gaon.example'));
    const one = await call('seal', { path: doc, image_path: img, anchor: '(인)' });
    const two = await call('seal', { path: one.output_path, image_path: img, anchor: '(서명)' });
    expect(two.placed).toBe(1);
    const { redact } = await import('../src/core/redact/index.js');
    const { sendProgress } = await import('../src/infra/progress.js');
    const ac = new AbortController();
    // 사본을 만든 뒤 그림 속 글자를 읽기 시작할 때 멈추기를 누른다
    vi.mocked(sendProgress).mockImplementation((p) => { if (/그림 속 글자를 읽는 중/.test(p.message ?? '')) ac.abort(); });
    const dir = join(env.base, '멈춤 결과');
    try {
      await expect(redact({ path: two.output_path, rules: ['email'], output_dir: dir }, ac.signal)).rejects.toThrow();
    } finally {
      vi.mocked(sendProgress).mockReset();
    }
    expect(ac.signal.aborted).toBe(true);
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  }, 60_000);

  it('주소만 있는 문서 — 엔진 규칙에 안 걸려도 가린 사본을 만들고, 첫 쪽 미리보기 글에도 남기지 않는다', async () => {
    const JSZip = (await import('jszip')).default;
    const src = join(env.work, '주소만.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx('# 방문 안내\n\n오실 곳: 가온시 한빛로 123, 101동 1004호\n')));
    const r = await call('redact', { path: src, rules: ['address'] });
    expect(r.total).toBe(1);
    expect(r.residual).toBe(0);
    expect(r.output_path).toMatch(/주소만_가림\.hwpx$/);
    const out = readFileSync(r.output_path);
    const back = await parse(out);
    if (!back.success) throw new Error(back.error);
    expect(back.markdown).toContain('가온시');
    expect(back.markdown).not.toContain('한빛로');
    const zip = await JSZip.loadAsync(out);
    const preview = await zip.file('Preview/PrvText.txt')?.async('string');
    expect(preview ?? '').not.toContain('한빛로');
    expect(Object.keys(zip.files)[0]).toBe('mimetype');
  });

  it('남길 것 — 기관 대표번호·담당 공무원 이름은 가리지 않고, 나머지는 가린다', async () => {
    const doc = join(env.work, '안내문.hwpx');
    writeFileSync(doc, Buffer.from(await markdownToHwpx('# 안내\n\n문의: 주무관 김가온(031-000-1234), 신청인 연락처 010-2345-6789\n')));
    const r = await call('redact', { path: doc, rules: ['phone', 'name'], keep: ['031-000-1234', '김가온'] });
    expect(r.kept).toBe(2);
    expect(JSON.stringify(r.hits)).not.toContain('031-');
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    expect(back.markdown).toContain('031-000-1234');
    expect(back.markdown).toContain('김가온');
    expect(back.markdown).not.toContain('010-2345-6789');
  });

  it('남길 것 — 다른 사람 이름이 같은 모양(김●●)으로 가려져도 그 자리에 남길 이름을 넣지 않고, 찾은 곳에서 빼지도 않는다', async () => {
    const JSZip = (await import('jszip')).default;
    // 테두리 없는 한 칸짜리 틀 표 속 명단 표: 엔진(기본 출력)은 틀을 풀어 "성명" 머리글로 김철수를 가리지만, 서식 그대로 출력(keep)에서는 그 문맥이 안 보인다
    const zip = await JSZip.loadAsync(Buffer.from(await markdownToHwpx('# 안내\n\n담당: 주무관 김민수\n\n<table><tr><td><table><tr><th>성명</th><th>부서</th></tr><tr><td>김철수</td><td>총무과</td></tr></table></td></tr></table>\n')));
    const part = 'Contents/section0.xml';
    const xml = await zip.file(part)!.async('string');
    const outer = xml.indexOf('<hp:tbl');
    const inner = xml.indexOf('<hp:tbl', outer + 1);
    // 바깥 틀 표와 그 칸만 테두리 없는 모양(borderFill 1)으로
    zip.file(part, xml.slice(0, outer) + xml.slice(outer, inner).replace(/borderFillIDRef="2"/g, 'borderFillIDRef="1"') + xml.slice(inner));
    const src = join(env.work, '틀 표 명단.hwpx');
    writeFileSync(src, await zip.generateAsync({ type: 'nodebuffer' }));
    const shown = await parse(readFileSync(src));
    expect(shown.success && shown.markdown).toContain('| 김철수 |'); // 전제: 기본 출력은 틀을 풀어 명단 표로 보인다

    const opts = { path: src, rules: ['name'], keep: ['김민수'] };
    // 미리 찾기: 김철수는 찾은 곳에 남는다 (빼면 "찾지 못했습니다"로 나와 원본을 그대로 내보낼 수 있다)
    const dry = await call('redact', { ...opts, dry_run: true });
    expect(dry.total).toBeGreaterThanOrEqual(1);
    const r = await call('redact', opts);
    expect(r.kept).toBe(1);
    expect(r.total).toBeGreaterThanOrEqual(1);
    const back = await parse(readFileSync(r.output_path), { layoutTables: 'keep' });
    if (!back.success) throw new Error(back.error);
    // 남길 이름은 제자리에만, 김철수 자리는 가린 그대로
    expect(back.markdown.match(/김민수/g)).toHaveLength(1);
    expect(back.markdown).toContain('주무관 김민수');
    expect(back.markdown).toContain('<td>김●●</td>');
    expect(back.markdown).not.toContain('김철수');
  });

  it('정보공개 공개본(이름·주소까지) — 도로명 주소 "가온시 한빛로 123, 101동 1004호" 까지 가린다 (kordoc 주소 규칙이 놓치는 꼴)', async () => {
    const DISCLOSURE = ['rrn', 'phone', 'email', 'card', 'account', 'passport', 'driver', 'brn', 'name', 'address'];
    const dry = await call('redact', { path: CLAIM, dry_run: true, rules: DISCLOSURE });
    expect(dry.hits.some((h: { rule: string }) => h.rule === 'address')).toBe(true);
    const r = await call('redact', { path: CLAIM, rules: DISCLOSURE, output_dir: join(env.out, '공개본') });
    expect(JSON.stringify(r)).not.toContain('한빛로 123');
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    expect(back.markdown).not.toContain('한빛로 123');
    expect(back.markdown).not.toContain('1004호');
    expect(back.markdown).toContain('가온시'); // 시·군·구 이름은 남긴다 (kordoc 주소 가림과 같은 모양)
  }, 60_000);

  it('주소 규칙 — 도로명·지번 + 동·호는 잡고, 시 이름 뒤 보통 문장·문서번호는 안 잡는다', async () => {
    const { redactText } = await import('../src/core/redact/rules.js');
    const mask = (s: string) => redactText(s, { rules: ['address'] }).text;
    expect(mask('주소: 가온시 한빛로 123, 101동 1004호')).toBe('주소: 가온시 ●●● ●●●, ●●●● ●●●●●');
    expect(mask('경기도 가온시 중앙동 123-4번지')).toBe('경기도 가온시 ●●● ●●●-●●●');
    expect(mask('가온시 한빛로12번길 34')).not.toContain('34');
    for (const s of ['2026년 가온시 생활체육 시설 사용료', '가온시 체육진흥과-1234(2026.10.5.)', '가온시 시민 300명 참가']) expect(mask(s)).toBe(s);
    // 주소를 고르지 않으면 건드리지 않는다
    expect(redactText('가온시 한빛로 123', { rules: ['phone'] }).text).toBe('가온시 한빛로 123');
  });

  it('보지 않은 항목을 밝힌다 — 이름·주소를 고르지 않으면 unchecked_rules', async () => {
    const r = await call('redact', { path: CLAIM, dry_run: true });
    expect(r.unchecked_rules).toEqual(['name', 'address', 'birth', 'vehicle']);
    const all = await call('redact', { path: CLAIM, dry_run: true, rules: ['rrn', 'phone', 'email', 'card', 'account', 'passport', 'driver', 'brn', 'name', 'address', 'birth', 'vehicle'] });
    expect(all.unchecked_rules).toEqual([]);
  });

  it('잘못된 마스크 문자는 안내', async () => {
    await expect(call('redact', { path: CLAIM, mask_char: 'ab' })).rejects.toThrow();
  });

  it('일괄 — 건수·잔존', async () => {
    const r = await call('redact_batch', { paths: [CLAIM, LETTER_PDF] });
    expect(r.results.every((x: { ok: boolean; residual: number }) => x.ok && x.residual === 0)).toBe(true);
    expect(r.results[0].total).toBeGreaterThanOrEqual(4);
  }, 60_000);
});

describe('seal·patch_document·validate_hwpx', () => {
  it('도장 — 앵커 위에 그림, 결과는 구조 검사 통과', async () => {
    const doc = join(env.work, '신청서.hwpx');
    writeFileSync(doc, Buffer.from(await markdownToHwpx('# 신청서\n\n신청인 홍길동 (인)\n')));
    const img = join(env.work, '도장.png');
    writeFileSync(img, await makePng(200, 200, '印'));
    const r = await call('seal', { path: doc, image_path: img, anchor: '(인)' });
    expect(r.placed).toBe(1);
    expect((await call('validate_hwpx', { path: r.output_path })).ok).toBe(true);
    // 없는 자리 글: 오류 대신 placed 0 + 할 일, 파일을 만들지 않는다
    const none = await call('seal', { path: doc, image_path: img, anchor: '(없는 문구)' });
    expect(none).toMatchObject({ placed: 0, output_path: '' });
    expect(none.reason).toContain('찾지 못해');
    expect(none.reason).not.toMatch(/occurrence|place_seal/);
  });

  it('도장 — 띄어 쓴 "( 인 )" 도 (인) 자리로 찾는다', async () => {
    const doc = join(env.work, '신청서2.hwpx');
    writeFileSync(doc, Buffer.from(await markdownToHwpx('# 신청서\n\n신청인 홍길동 ( 인 )\n')));
    const img = join(env.work, '도장.png');
    writeFileSync(img, await makePng(200, 200, '印'));
    const r = await call('seal', { path: doc, image_path: img, anchor: '(인)' });
    expect(r).toMatchObject({ placed: 1, anchor: '( 인 )' });
  });

  it('도장 — (인) 이 여러 곳이면 첫 곳에만 찍고(남의 서명 자리일 수 있다) 남긴 곳 수를 알린다', async () => {
    const doc = join(env.work, '확인서.hwpx');
    writeFileSync(doc, Buffer.from(await markdownToHwpx('# 확인서\n\n신청인 홍길동 (인)\n\n| 확인자 | 김가온 (인) |\n| --- | --- |\n| 담당 | 이두리 ( 인 ) |\n\n위 사람 (인)\n')));
    const img = join(env.work, '도장.png');
    writeFileSync(img, await makePng(200, 200, '印'));
    const r = await call('seal', { path: doc, image_path: img, anchor: '(인)' });
    expect(r.placed).toBe(1);
    expect(r.others).toBe(3);
    expect((await call('validate_hwpx', { path: r.output_path })).ok).toBe(true);
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(readFileSync(r.output_path))).file('Contents/section0.xml')!.async('text');
    expect(xml.split('kordoc seal').length - 1).toBe(1);
    // 찍은 곳은 첫 (인) 인 신청인 자리
    expect(xml.indexOf('kordoc seal')).toBeLessThan(xml.indexOf('김가온'));
  });

  it('도장 — (인) 이 없는 공문은 발신명의(가온도지사) 끝 글자에 찍는다', async () => {
    const img = join(env.work, '도장.png');
    writeFileSync(img, await makePng(200, 200, '印'));
    const r = await call('seal', { path: sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx'), image_path: img, anchor: '(인)' });
    expect(r).toMatchObject({ placed: 1, anchor: '사' });
    expect((await call('validate_hwpx', { path: r.output_path })).ok).toBe(true);
    // 도장 그림이 발신명의 문단에 들어갔다
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(readFileSync(r.output_path))).file('Contents/section0.xml')!.async('text');
    const name = xml.indexOf('가온도지사');
    const at = xml.indexOf('kordoc seal');
    expect(at).toBeGreaterThan(name);
    expect(at).toBeLessThan(xml.indexOf('</hp:p>', name));
  });

  it('도장 — (인)도 발신명의도 없는 보고서는 placed 0 과 이유, 개발자 문장 없음', async () => {
    const img = join(env.work, '도장.png');
    writeFileSync(img, await makePng(200, 200, '印'));
    const before = readdirSync(env.out).length;
    const r = await call('seal', { path: sample('4-보고서_디지털 행정 혁신 추진계획.hwpx'), image_path: img, anchor: '(인)' });
    expect(r).toMatchObject({ placed: 0, output_path: '' });
    expect(r.reason).toContain('(인)');
    expect(readdirSync(env.out).length).toBe(before);
  });

  it('고친 글 반영 — 서식 그대로', async () => {
    const src = sample('취합/교육수요조사서_총무과.hwpx');
    const md = (await call('convert', { path: src, keep_layout: true, save: false })).content as string;
    expect(md).toContain('이가람');
    const r = await call('patch_document', { path: src, markdown: md.replace('이가람', '박가온') });
    expect(r.applied).toBe(1);
    const back = await parse(readFileSync(r.output_path));
    expect(back.success && back.markdown).toContain('박가온');
  });

  it('예전 판 HWPX(version.xml 없음)로 낸 사본에도 version.xml 을 넣는다 — 가리기·도장·고친 글 반영 결과가 구조 검사를 통과', async () => {
    const JSZip = (await import('jszip')).default;
    const old = async (from: string, name: string) => {
      const zip = await JSZip.loadAsync(readFileSync(from));
      zip.remove('version.xml');
      const to = join(env.work, name);
      writeFileSync(to, await zip.generateAsync({ type: 'nodebuffer' }));
      return to;
    };
    const has = async (p: string) => !!(await JSZip.loadAsync(readFileSync(p))).file('version.xml');
    const claim = await old(CLAIM, '옛청구서.hwpx');
    expect(await has(claim)).toBe(false);
    expect((await call('validate_hwpx', { path: claim })).ok).toBe(false);

    const red = await call('redact', { path: claim });
    expect(await has(red.output_path)).toBe(true);
    expect((await call('validate_hwpx', { path: red.output_path })).ok).toBe(true);

    const letter = await old(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx'), '옛공문.hwpx');
    const img = join(env.work, '도장.png');
    writeFileSync(img, await makePng(200, 200, '印'));
    const sealed = await call('seal', { path: letter, image_path: img, anchor: '(인)' });
    expect(sealed.placed).toBe(1);
    expect(await has(sealed.output_path)).toBe(true);

    const form = await old(sample('취합/교육수요조사서_총무과.hwpx'), '옛조사서.hwpx');
    const md = (await call('convert', { path: form, keep_layout: true, save: false })).content as string;
    const patched = await call('patch_document', { path: form, markdown: md.replace('이가람', '박가온') });
    expect(patched.applied).toBe(1);
    expect(await has(patched.output_path)).toBe(true);
    expect((await call('validate_hwpx', { path: patched.output_path })).ok).toBe(true);
  }, 60_000);

  it('구조 검사 — 깨진 HWPX', async () => {
    const bad = join(env.work, '깨짐.hwpx');
    writeFileSync(bad, 'PK not really');
    const r = await call('validate_hwpx', { path: bad });
    expect(r.ok).toBe(false);
    expect(r.issues[0].severity).toBe('error');
  });
});

describe('collect_fields·collect_run', () => {
  it('다섯 부서 서식 → 칸 후보 → 엑셀 한 장', async () => {
    const f = await call('collect_fields', { paths: FORMS });
    expect(f.fields.find((x: { label: string }) => x.label === '부서명')).toMatchObject({ count: 5 });
    const r = await call('collect_run', { paths: FORMS, fields: ['부서명', '담당자', '희망인원'] });
    expect(r.rows).toBe(5);
    expect(r.failed).toEqual([]);
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    expect(back.markdown).toContain('총무과');
    expect(back.markdown).toContain('이가람');
  });
});

describe('write_file·read_file_b64', () => {
  it('덮어쓰기 거절 기본·허용 확장자·읽기', async () => {
    const p = join(env.work, '내보내기.hwpx');
    const data = readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx'));
    await call('write_file', { path: p, data_b64: data.toString('base64') });
    await expect(call('write_file', { path: p, data_b64: data.toString('base64') })).rejects.toThrow(/같은 이름의 파일이 있어/);
    await call('write_file', { path: p, data_b64: data.toString('base64'), overwrite: true });
    const r = await call('read_file_b64', { path: p });
    expect(r).toMatchObject({ name: '내보내기.hwpx', size: data.length });
    expect(Buffer.from(r.data_b64, 'base64').equals(data)).toBe(true);
    await expect(call('write_file', { path: join(env.work, 'x.exe'), data_b64: 'AA==' })).rejects.toThrow(/저장할 수 없습니다/);
    expect(existsSync(join(SAMPLES, '내보내기.hwpx'))).toBe(false);
  });
});

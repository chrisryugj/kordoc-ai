/** 38차 가리기: HWP 끊긴 번호 남은 곳은 별도(doc-redact), 여기는 곡선 글자 쪽·빈 쪽·메모 작성자·이름 바뀐 HWPX·멈춤 */
import { describe, it, expect, vi } from 'vitest';
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { addMemoHwpx, markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { ocrModelsReady } from '../src/core/system/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
const ctl = { current: null as AbortController | null };
vi.mock('../src/core/converter/index.js', async (orig) => {
  const m = await orig<typeof import('../src/core/converter/index.js')>();
  return { ...m, parseDoc: vi.fn(async (path: string, opts: Parameters<typeof m.parseDoc>[1]) => {
    // 사본 이름 고치기 단계의 읽기(그림 없이·글자 읽기 끔)가 시작될 때 멈춤을 누른다
    if (ctl.current && opts?.ocr === 'off' && opts?.images === false) ctl.current.abort(new DOMException('멈췄습니다', 'AbortError'));
    return m.parseDoc(path, opts);
  }) };
});
// 한글 문서는 사본 손질 작업(redact-finish)이 원본 글을 함께 돌려줘 사본 이름 고치기가 다시 읽지 않는다(63차): 그 작업이 끝나 사본을 옮긴 뒤 멈춘다
vi.mock('../src/infra/worker.js', async (orig) => {
  const m = await orig<typeof import('../src/infra/worker.js')>();
  return { ...m, runJob: (kind: string, data: unknown, opts: Parameters<typeof m.runJob>[2]) => {
    const h = m.runJob(kind, data, opts);
    if (kind !== 'redact-finish') return h;
    return { ...h, result: h.result.then((v) => { ctl.current?.abort(new DOMException('멈췄습니다', 'AbortError')); return v; }) };
  } };
});

const env = setupEnv();

describe('PDF', () => {
  it.skipIf(!ocrModelsReady())('글자층이 멀쩡한 쪽에 곡선으로 그린 전화번호도 읽어 가린다', async () => {
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([595, 842]);
    for (let k = 0; k < 14; k++) page.drawText(`Section ${k + 1}: the committee reviewed the annual plan and budget items.`, { x: 50, y: 780 - 22 * k, size: 12, font });
    const face = fontkit.create(readFileSync(join(__dirname, 'fixtures', 'fonts', 'LiberationSans-Regular.ttf')));
    const run = face.layout('Applicant phone 010-2345-6789');
    const s = 16 / face.unitsPerEm;
    let x = 50;
    run.glyphs.forEach((g, i) => { const d = g.path.scale(1, -1).toSVG(); if (d) page.drawSvgPath(d, { x, y: 400, scale: s, color: rgb(0, 0, 0) }); x += run.positions[i].xAdvance * s; });
    page.drawText('Contact: hong.gildong@example.com', { x: 50, y: 120, size: 12, font });
    const src = join(env.work, '곡선.pdf');
    writeFileSync(src, await pdf.save());
    const r = await call('redact', { path: src, rules: ['phone', 'email'] });
    expect(r.total).toBe(2);
    const again = await call('redact', { path: r.output_path, rules: ['phone', 'email'], dry_run: true });
    expect(again.total).toBe(0);
  }, 120_000);

  it.skipIf(!ocrModelsReady())('빈 쪽은 읽지 못한 쪽이 아니다 (남은 의심으로 세던 것)', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([595, 842]);
    pdf.addPage([595, 842]).drawText('Contact phone 010-1234-5678', { x: 60, y: 760, size: 18, font });
    const src = join(env.work, '빈쪽.pdf');
    writeFileSync(src, await pdf.save());
    const r = await call('redact', { path: src, rules: ['phone'] });
    expect([r.total, r.residual]).toEqual([1, 0]);
  }, 120_000);
});

describe('한글 작성자', () => {
  const rich = async () => {
    const memo = await addMemoHwpx(await markdownToHwpx('# 민원 처리 결과 통보\n\n신청인 홍길동 님의 민원을 처리했습니다.'), [{ anchor: '민원 처리 결과 통보', text: '검토 의견: 확인함', author: '이담당' }]);
    const zip = await JSZip.loadAsync(memo.buffer);
    const hpf = (await zip.file('Contents/content.hpf')!.async('string')).replace('<opf:metadata>', '<opf:metadata><opf:meta name="creator" content="text">홍길동</opf:meta><opf:meta name="lastsaveby" content="text">이담당</opf:meta>');
    zip.file('Contents/content.hpf', hpf);
    return zip.generateAsync({ type: 'nodebuffer' });
  };

  it('메모 필드 명령의 작성자 칸도 비우고, HWPX 를 .hwp 이름으로 둔 파일도 작성자를 지운다', async () => {
    for (const name of ['메모.hwpx', '이름만 hwp.hwp']) {
      const src = join(env.work, name);
      writeFileSync(src, await rich());
      const r = await call('redact', { path: src, rules: ['name'] });
      const zip = await JSZip.loadAsync(readFileSync(r.output_path));
      const all = (await Promise.all(zip.file(/\.(xml|hpf)$/).map((f) => f.async('string')))).join('\n');
      expect(all, name).not.toContain('이담당');
      expect(all, name).toMatch(/<opf:meta name="lastsaveby" content="text"><\/opf:meta>/);
    }
  });
});

describe('일괄 가리기 멈춤', () => {
  it('사본 이름 고치기 단계에서 멈추면 멈춤으로 끝나고 이름에 개인정보가 든 사본을 남기지 않는다', async () => {
    const src = join(env.work, '홍길동_민원.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx('# 민원\n\n신청인 홍길동 주민등록번호 900101-1234567')));
    copyFileSync(src, join(env.work, '둘째.hwpx'));
    ctl.current = new AbortController();
    const { redactBatch } = await import('../src/core/redact/index.js');
    await expect(redactBatch({ paths: [src, join(env.work, '둘째.hwpx')], rules: ['rrn', 'name'] }, ctl.current.signal)).rejects.toThrow();
    ctl.current = null;
    expect(readdirSync(env.out).filter((f) => f.includes('홍길동'))).toEqual([]);
  });
});

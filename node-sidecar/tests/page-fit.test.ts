/** 쪽 맞춤 다듬기: 넘친 한두 줄 당기기·빈 줄만 넘친 쪽·쪽 끝 제목·쪽을 넘는 표의 제목 줄, 결재 전 점검의 쪽 나눔 지적 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import JSZip from 'jszip';
import { hwpxToHwp, markdownToHwpx, parse, renderDocumentToScene, validateHwpx } from 'kordoc';
import { fitBytes, pageFitScan, scanBytes } from '../src/core/page-fit/index.js';
import { runWorkTool, type Dispatch } from '../src/core/agent-tools/index.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const LINE = '가온시는 문서 업무 시간을 줄이려고 표준 서식과 자동 취합을 함께 도입하며 담당자 교육을 병행한다.';
const hwpx = async (md: string) => new Uint8Array(await markdownToHwpx(md));
const pages = async (b: Uint8Array) => (await renderDocumentToScene(Buffer.from(b), {})).scene.pages.length;
const section = async (b: Uint8Array) => (await JSZip.loadAsync(b)).file('Contents/section0.xml')!.async('string');
const header = async (b: Uint8Array) => (await JSZip.loadAsync(b)).file('Contents/header.xml')!.async('string');
const text = async (b: Uint8Array) => { const r = await parse(Buffer.from(b)); if (!r.success) throw new Error('parse'); return r.markdown.replace(/\s+/g, ''); };
const paraPrOf = (head: string, id: string) => new RegExp(`<hh:paraPr\\b[^>]*\\sid="${id}"[\\s\\S]*?</hh:paraPr>`).exec(head)?.[0] ?? '';

/** 줄 수를 늘려 가며 조건에 맞는 문서를 찾는다 */
async function find(make: (n: number) => Promise<Uint8Array>, ok: (s: Awaited<ReturnType<typeof scanBytes>>) => boolean, from: number, to: number): Promise<Uint8Array> {
  for (let n = from; n < to; n++) {
    const b = await make(n);
    if (ok(await scanBytes(b))) return b;
  }
  throw new Error('조건에 맞는 시험 문서를 만들지 못했습니다');
}

const body = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}) ${LINE}`);
/** 마지막 쪽에 한두 줄만 넘친 문서 */
const spillDoc = () => find((n) => hwpx(['# 시험 문서', '', ...body(n)].join('\n\n')), (s) => s.findings.some((f) => f.kind === 'spill'), 30, 60);

describe('넘친 한두 줄', () => {
  it('줄 간격을 5%p 줄여 한 쪽을 줄인 사본: 글은 그대로, 원래 문단 모양은 두고 복제한 모양에 단다', async () => {
    const b = await spillDoc();
    expect(await pages(b)).toBe(2);
    const r = await fitBytes(b);
    expect(r.result).toMatchObject({ pages_before: 2, pages_after: 1, notes: [] });
    expect(r.result.changes).toEqual([expect.objectContaining({ kind: 'spill', page: 2, message: expect.stringContaining('줄 간격 160% → 155%') })]);
    const out = r.bytes!;
    expect(await pages(out)).toBe(1);
    expect((await validateHwpx(Buffer.from(out))).ok).toBe(true);
    expect(await text(out)).toBe(await text(b));
    // 본문 문단은 155% 짜리 새 문단 모양으로, 원래 모양(160%)은 header 에 그대로
    const head = await header(out);
    const sec = await section(out);
    const ids = [...new Set([...sec.matchAll(/<hp:p\b[^>]*paraPrIDRef="(\d+)"/g)].map((m) => m[1]))];
    expect(ids.some((id) => /<hh:lineSpacing\b[^>]*value="155"/.test(paraPrOf(head, id)))).toBe(true);
    expect(head).toMatch(/value="160"/);
    expect(head.match(/<hh:paraProperties\b[^>]*itemCnt="(\d+)"/)![1]).toBe(String((head.match(/<hh:paraPr\b/g) ?? []).length));
  });

  it('넘친 쪽에 빈 줄만 있으면 그 빈 줄을 지운다', async () => {
    // 본문이 1쪽을 거의 채운 뒤 빈 문단들이 다음 쪽으로 밀린 문서
    const b = await find(async (n) => {
      const x = await hwpx(['# 시험 문서', '', ...body(n)].join('\n\n'));
      const zip = await JSZip.loadAsync(x);
      const sec = await zip.file('Contents/section0.xml')!.async('string');
      const pr = /<hp:p\b[^>]*paraPrIDRef="(\d+)"[^>]*><hp:run charPrIDRef="(\d+)"><hp:t>\d+\)/.exec(sec)!;
      const blank = `<hp:p paraPrIDRef="${pr[1]}" styleIDRef="0"><hp:run charPrIDRef="${pr[2]}"/></hp:p>`;
      zip.file('Contents/section0.xml', sec.replace('</hs:sec>', `${blank.repeat(6)}</hs:sec>`));
      return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
    }, (s) => s.findings.some((f) => f.kind === 'spill' && !f.text), 28, 60);
    const r = await fitBytes(b);
    expect(r.result.changes).toEqual([expect.objectContaining({ kind: 'blank', message: expect.stringMatching(/끝에 있던 빈 줄 \d+개를 지워 \d+쪽을 없앴습니다/) })]);
    expect(r.result.pages_after).toBe(r.result.pages_before - 1);
    expect(await text(r.bytes!)).toBe(await text(b));
    // 줄 간격은 건드리지 않는다
    expect(await header(r.bytes!)).toBe(await header(b));
  });

  it('글 줄 간격으로 못 당기면 빈 줄 간격을 60% 까지 줄인다 (글 문단은 그대로)', async () => {
    // 글 문단은 고정 줄 간격(줄일 수 없음), 글 사이 빈 문단은 100% — 빈 줄을 100% 아래로 줄여야만 앞 쪽에 들어가는 문서
    const b = await find(async (n) => {
      const zip = await JSZip.loadAsync(await hwpx(['# 시험 문서', '', ...body(n)].join('\n\n')));
      let head = await zip.file('Contents/header.xml')!.async('string');
      let sec = await zip.file('Contents/section0.xml')!.async('string');
      const pr = /<hp:p\b[^>]*paraPrIDRef="(\d+)"[^>]*><hp:run charPrIDRef="(\d+)"><hp:t>\d+\)/.exec(sec)!;
      const src = new RegExp(`<hh:paraPr\\b[^>]*\\sid="${pr[1]}"[\\s\\S]*?</hh:paraPr>`).exec(head)![0];
      const ids = [...head.matchAll(/<hh:paraPr\b[^>]*\sid="(\d+)"/g)].map((m) => Number(m[1]));
      const blankId = String(Math.max(...ids) + 1);
      const blankPr = src.replace(/(<hh:paraPr\b[^>]*\sid=")\d+"/, `$1${blankId}"`).replace(/<hh:lineSpacing type="PERCENT" value="\d+"/g, '<hh:lineSpacing type="PERCENT" value="100"');
      // 글 문단 모양은 모두 고정 줄 간격으로 (제목도: 줄일 데가 빈 줄뿐이게)
      head = head.replace(/<hh:lineSpacing type="PERCENT" value="\d+"/g, '<hh:lineSpacing type="FIXED" value="1600"').replace('</hh:paraProperties>', `${blankPr}</hh:paraProperties>`)
        .replace(/(<hh:paraProperties\b[^>]*itemCnt=")(\d+)"/, (_m, a: string, c: string) => `${a}${Number(c) + 1}"`);
      const blank = `<hp:p paraPrIDRef="${blankId}" styleIDRef="0"><hp:run charPrIDRef="${pr[2]}"/></hp:p>`;
      sec = sec.replace(new RegExp(`(<hp:p\\b[^>]*paraPrIDRef="${pr[1]}"[\\s\\S]*?</hp:p>)`, 'g'), `$1${blank}`);
      zip.file('Contents/header.xml', head);
      zip.file('Contents/section0.xml', sec);
      return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
    }, (x) => x.findings.some((f) => f.kind === 'spill' && !!f.text), 14, 40);
    const r = await fitBytes(b);
    expect(r.result.pages_after).toBe(r.result.pages_before - 1);
    expect(r.result.changes[0]?.message).toMatch(/빈 줄 간격 줄임/);
    expect(await text(r.bytes!)).toBe(await text(b));
    expect(await header(r.bytes!)).toMatch(/<hh:lineSpacing type="PERCENT" value="60"/);
  });

  it('줄 간격·위아래 간격을 줄일 수 없으면(고정 줄 간격, 간격 0) 그대로 두고 까닭을 알린다', async () => {
    // 줄 간격이 모두 고정 값(1600 = 16pt)이고 문단 위아래 간격이 0 인 문서에서 마지막 쪽에 몇 줄만 넘친 것
    const b = await find(async (n) => {
      const zip = await JSZip.loadAsync(await hwpx(['# 시험 문서', '', ...body(n)].join('\n\n')));
      const head = await zip.file('Contents/header.xml')!.async('string');
      zip.file('Contents/header.xml', head.replace(/<hh:lineSpacing type="PERCENT" value="(\d+)"/g, '<hh:lineSpacing type="FIXED" value="1600"').replace(/(<hc:(?:prev|next)\b[^>]*\svalue=")\d+"/g, '$10"'));
      return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
    }, (s) => s.findings.some((f) => f.kind === 'spill'), 30, 80);
    const r = await fitBytes(b);
    expect(r.bytes).toBeUndefined();
    expect(r.result.notes[0]).toMatch(/앞 쪽에 들어가지 않아 그대로 두었습니다/);
  });
});

describe('쪽 끝 제목', () => {
  /** 본문 n줄 뒤에 한 줄, 그 뒤 본문 25줄 */
  const headDoc = (n: number, line: string) => hwpx(['# 시험 문서', '', ...body(n), line, '', ...body(25)].join('\n\n'));
  let at = 0;

  it('쪽 끝에 제목만 남으면 다음 문단과 함께 두어 다음 쪽으로 옮긴다 (쪽 수는 그대로)', async () => {
    for (at = 20; at < 45; at++) if ((await scanBytes(await headDoc(at, '□ 추진 계획'))).findings.some((f) => f.kind === 'heading')) break;
    const b = await headDoc(at, '□ 추진 계획');
    const scan = await scanBytes(b);
    expect(scan.findings.find((f) => f.kind === 'heading')).toMatchObject({ page: 1, text: '□ 추진 계획', message: '1쪽 끝에 제목만 남고 내용은 다음 쪽에서 시작합니다.' });
    const r = await fitBytes(b);
    expect(r.result.changes).toContainEqual(expect.objectContaining({ kind: 'heading', page: 1, text: '□ 추진 계획' }));
    expect(r.result.pages_after).toBeLessThanOrEqual(r.result.pages_before);
    // 고친 문서는 그 제목이 더는 쪽 끝에 남지 않고, 제목 문단 모양에 keepWithNext
    expect((await scanBytes(r.bytes!)).findings.filter((f) => f.kind === 'heading')).toEqual([]);
    const sec = await section(r.bytes!);
    const id = /<hp:p\b[^>]*paraPrIDRef="(\d+)"[^>]*>(?:(?!<\/hp:p>)[\s\S])*?□ 추진 계획/.exec(sec)![1];
    expect(paraPrOf(await header(r.bytes!), id)).toMatch(/keepWithNext="1"/);
  });

  it('제목과 내용 사이에 빈 문단이 있으면 제목 앞에서 쪽을 나눠 실제로 옮긴다', async () => {
    /** 제목 문단 바로 뒤에 빈 문단 하나를 끼운 문서 */
    const withBlank = async (n: number) => {
      const zip = await JSZip.loadAsync(await headDoc(n, '□ 추진 계획'));
      const sec = await zip.file('Contents/section0.xml')!.async('string');
      const at = sec.indexOf('</hp:p>', sec.indexOf('□ 추진 계획')) + '</hp:p>'.length;
      const pr = /<hp:p\b[^>]*paraPrIDRef="(\d+)"[^>]*><hp:run charPrIDRef="(\d+)"><hp:t>\d+\)/.exec(sec)!;
      zip.file('Contents/section0.xml', sec.slice(0, at) + `<hp:p paraPrIDRef="${pr[1]}" styleIDRef="0"><hp:run charPrIDRef="${pr[2]}"/></hp:p>` + sec.slice(at));
      return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
    };
    const b = await find(withBlank, (s) => s.findings.some((f) => f.kind === 'heading'), 20, 45);
    const r = await fitBytes(b);
    // 옮겨 간 것을 다시 재 보고서야 알린다
    expect(r.result.changes).toContainEqual(expect.objectContaining({ kind: 'heading', text: '□ 추진 계획', message: expect.stringContaining('문단 앞에서 쪽 나눔') }));
    const sec = await section(r.bytes!);
    const id = /<hp:p\b[^>]*paraPrIDRef="(\d+)"[^>]*>(?:(?!<\/hp:p>)[\s\S])*?□ 추진 계획/.exec(sec)![1];
    expect(paraPrOf(await header(r.bytes!), id)).toMatch(/pageBreakBefore="1"/);
    expect(await text(r.bytes!)).toBe(await text(b));
  });

  it('같은 자리의 주석·첨부 목록·쌍점 뒤 내용이 붙은 번호 줄·둘째 단계 항목은 제목으로 보지 않는다', async () => {
    expect(at).toBeGreaterThan(0);
    for (const line of ['※ 기한 후 신청 지급분 제외', '붙임 근무변경 계획 1부.', '1. 관련: 행정안전부-1234(2026. 5. 1.)', '❍ 둘째 단계 항목', '추진 계획을 다음과 같이 보고합니다.']) {
      const s = await scanBytes(await headDoc(at, line));
      expect(s.findings.filter((f) => f.kind === 'heading').map((f) => f.text)).toEqual([]);
    }
  });
});

describe('쪽 끝 번호 목록 항목', () => {
  it('앞뒤가 같은 번호 체계의 이웃 번호(가.·나.·다.)면 목록 항목이라 제목으로 보지 않는다', async () => {
    const list = ['가. 사전 점검 계획 수립', '나. 위생검사 후 결과 입력', '다. 점검 결과 보고'];
    let seen = 0;
    for (let n = 20; n < 45; n++) {
      const s = await scanBytes(await hwpx(['# 시험 문서', '', ...body(n), ...list, ...body(25)].join('\n\n')));
      seen += s.findings.filter((f) => f.kind === 'heading' && /^[가나다]\./.test(f.text)).length;
    }
    expect(seen).toBe(0);
  });
});

describe('쪽을 넘는 표의 제목 줄', () => {
  it('첫 줄을 제목 칸으로 표시하고 제목 줄 자동 반복을 켠다 (다른 줄은 그대로)', async () => {
    const rows = Array.from({ length: 70 }, (_, i) => `| ${i + 1} | 가온시 ${i + 1}번 사업 | ${(i + 1) * 1000} |`);
    const src = await hwpx(['# 사업 목록', '', '| 연번 | 사업명 | 금액 |', '| --- | --- | --- |', ...rows].join('\n'));
    // 제목 줄 표시를 지운 표 (한글에서 제목 셀을 안 켠 표)
    const zip = await JSZip.loadAsync(src);
    const sec0 = await zip.file('Contents/section0.xml')!.async('string');
    zip.file('Contents/section0.xml', sec0.replace(/(<hp:tbl\b[^>]*\s)repeatHeader="1"/g, '$1repeatHeader="0"').replace(/(<hp:tc\b[^>]*\s)header="1"/g, '$1header="0"'));
    const b = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
    const scan = await scanBytes(b);
    expect(scan.findings).toContainEqual(expect.objectContaining({ kind: 'table', page: 1, text: '연번 · 사업명 · 금액', message: expect.stringContaining('다음 쪽에 제목 줄이 다시 나오지 않습니다') }));
    const r = await fitBytes(b);
    expect(r.result.changes).toContainEqual(expect.objectContaining({ kind: 'table', page: 1 }));
    const sec = await section(r.bytes!);
    expect(sec).toMatch(/<hp:tbl\b[^>]*repeatHeader="1"/);
    const cells = [...sec.matchAll(/<hp:tc\b[^>]*>/g)].map((m) => /header="(\d)"/.exec(m[0])?.[1]);
    expect(cells.slice(0, 3)).toEqual(['1', '1', '1']);
    expect(cells.slice(3).every((h) => h !== '1')).toBe(true);
    expect((await scanBytes(r.bytes!)).findings.filter((f) => f.kind === 'table')).toEqual([]);
    expect(await text(r.bytes!)).toBe(await text(b));
  });
});

describe('표 뒤 쪽 나누기', () => {
  it('쪽을 넘는 표 뒤에 쪽 나누기로 붙임이 오면 표는 그 앞 쪽에서 끝난 것으로 본다 (빈 쪽 나누기 문단도)', async () => {
    const rows = Array.from({ length: 70 }, (_, i) => `| ${i + 1} | 가온시 ${i + 1}번 사업 | ${(i + 1) * 1000} |`);
    const src = await hwpx(['# 사업 목록', '', '| 연번 | 사업명 | 금액 |', '| --- | --- | --- |', ...rows].join('\n'));
    for (const tail of [
      (pp: string, cp: string) => `<hp:p paraPrIDRef="${pp}" styleIDRef="0" pageBreak="1"><hp:run charPrIDRef="${cp}"><hp:t>붙임 2. 세부 계획</hp:t></hp:run></hp:p>`,
      (pp: string, cp: string) => `<hp:p paraPrIDRef="${pp}" styleIDRef="0" pageBreak="1"><hp:run charPrIDRef="${cp}"/></hp:p><hp:p paraPrIDRef="${pp}" styleIDRef="0"><hp:run charPrIDRef="${cp}"><hp:t>붙임 2. 세부 계획</hp:t></hp:run></hp:p>`,
    ]) {
      const zip = await JSZip.loadAsync(src);
      const sec = await zip.file('Contents/section0.xml')!.async('string');
      const pr = /<hp:p\b[^>]*paraPrIDRef="(\d+)"[^>]*><hp:run charPrIDRef="(\d+)">/.exec(sec)!;
      zip.file('Contents/section0.xml', sec.replace(/(<hp:tbl\b[^>]*\s)repeatHeader="1"/g, '$1repeatHeader="0"').replace(/(<hp:tc\b[^>]*\s)header="1"/g, '$1header="0"').replace('</hs:sec>', `${tail(pr[1], pr[2])}</hs:sec>`));
      const b = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
      expect(await pages(b)).toBe(3);
      const scan = await scanBytes(b);
      expect(scan.findings.filter((f) => f.kind === 'spill')).toEqual([]);
      expect(scan.findings).toContainEqual(expect.objectContaining({ kind: 'table', message: expect.stringContaining('1~2쪽') }));
    }
  });
});

describe('파일과 결재 전 점검', () => {
  it('고칠 곳이 없으면 사본을 만들지 않는다', async () => {
    const path = join(env.work, '짧은 문서.hwpx');
    writeFileSync(path, await hwpx(['# 짧은 문서', '', ...body(3)].join('\n\n')));
    const before = readdirSync(env.work).length;
    const r = await call('page_fit', { path });
    expect(r).toMatchObject({ pages_before: 1, pages_after: 1, changes: [], notes: [] });
    expect(r.output_path).toBeUndefined();
    expect(readdirSync(env.work).length).toBe(before);
  });

  it('page_fit: "이름_쪽맞춤.hwpx" 사본, 원본은 그대로. HWP 도 HWPX 사본으로', async () => {
    const b = await spillDoc();
    const path = join(env.work, '넘친 문서.hwpx');
    writeFileSync(path, b);
    const r = await call('page_fit', { path });
    expect(basename(r.output_path!)).toBe('넘친 문서_쪽맞춤.hwpx');
    expect(readFileSync(path).equals(Buffer.from(b))).toBe(true);
    expect(await pages(new Uint8Array(readFileSync(r.output_path!)))).toBe(1);

    const hwpPath = join(env.work, '넘친 문서 한글.hwp');
    writeFileSync(hwpPath, Buffer.from(await hwpxToHwp(b)));
    const h = await call('page_fit', { path: hwpPath });
    expect(h.changes.map((c) => c.kind)).toEqual(['spill']);
    expect(basename(h.output_path!)).toBe('넘친 문서 한글_쪽맞춤.hwpx');
    expect(existsSync(h.output_path!)).toBe(true);
    await expect(call('page_fit', { path: join(env.work, '없음.pdf') })).rejects.toThrow();
  });

  it('작업 도구 fit_pages: 다듬은 사본과 쪽 수·바꾼 곳을 알린다', async () => {
    const path = join(env.work, '도구로 다듬을 문서.hwpx');
    writeFileSync(path, await spillDoc());
    const dispatch: Dispatch = (m, p) => call(m, p as Record<string, unknown>);
    const r = await runWorkTool('fit_pages', { path }, dispatch);
    expect(r.isError).toBeFalsy();
    expect(r.summary).toMatch(/쪽 다듬기 2→1쪽/);
    expect(r.output).toMatch(/2쪽 → 1쪽[\s\S]*줄 간격 160% → 155%/);
    expect(existsSync(r.files![0])).toBe(true);
  });

  it('결재 전 점검이 쪽 나눔 지적을 쪽과 함께 넣고 page_fit 수를 알린다', async () => {
    const path = join(env.work, '점검할 문서.hwpx');
    writeFileSync(path, await spillDoc());
    const r = await call('precheck', { path });
    expect(r.checked).toContain('쪽 나눔');
    expect(r.page_fit).toBe(1);
    expect(r.items).toContainEqual(expect.objectContaining({ rule: 'PAGE_SPILL', category: '쪽 나눔', severity: 'warning', page: 2 }));
  });
  it('같은 파일을 다시 점검하면 쪽 나눔 결과를 다시 짜지 않고, 파일이 바뀌면 다시 잰다', async () => {
    const path = join(env.work, '다시 점검할 문서.hwpx');
    writeFileSync(path, await spillDoc());
    const a = await pageFitScan(path);
    expect(await pageFitScan(path)).toBe(a);
    // 내용이 바뀌면(크기·수정 시각) 새로 잰다
    writeFileSync(path, new Uint8Array(await markdownToHwpx('# 짧은 문서\n\n한 줄.')));
    expect(await pageFitScan(path)).not.toBe(a);
  });
});

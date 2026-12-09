/** 47차 리뷰 재현: 받은 공문 (지금 코드에서 실패해야 하는 시험만. 문서는 가상의 가온시·가온도 합성, 예제는 scratch 사본)
 *  실행: cd node-sidecar && node node_modules/vitest/vitest.mjs run --config <r47>/vitest.config.mjs r47-inbox */

import { describe, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { r47Env, R47, SRC } from './review47-env';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<any>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

// 엔진이 공문을 몇 번, 무엇으로 읽는지 본다 (읽기 결과는 그대로 돌려준다)
const seen = vi.hoisted(() => [] as Array<{ ocr?: string; markdown: string }>);
vi.mock('../src/core/converter/index.js', async (orig) => {
  const m = await orig<any>();
  return {
    ...m,
    parseDoc: async (path: string, opts: { ocr?: string } = {}) => {
      const r = await m.parseDoc(path, opts);
      seen.push({ ocr: opts.ocr, markdown: r.markdown });
      return r;
    },
    parseBytes: async (buf: Buffer, opts: { ocr?: unknown }, ...rest: unknown[]) => {
      const r = await m.parseBytes(buf, opts, ...rest);
      if (opts.ocr) seen.push({ ocr: 'image', markdown: r.markdown });
      return r;
    },
  };
});

describe('47차 받은 공문 기한', () => {
  it('R47-I1 시행일을 못 읽은 공문: 새해 초(2027-01-03)에 넣은 "12. 30.(수)까지"를 한 해 뒤(2027-12-30)로 미루지 않는다', async () => {
    const { extractInbox } = await import(`${SRC}/core/inbox/extract.ts`);
    const text = ['가온시', '수신 각 부서장', '제목 연말 실적 자료 제출', '', '1. 2026년 실적 자료를 12. 30.(수)까지 제출하여 주시기 바랍니다.', '', '끝.', '', '가온시장'].join('\n');
    // 같은 글을 12월에 넣으면 2026-12-30 (2026-12-30 은 수요일, 2027-12-30 은 목요일)
    expect(extractInbox(text, '2026-12-20').requests[0].due).toBe('2026-12-30');
    const ex = extractInbox(text, '2027-01-03');
    expect(ex.sent_date).toBeUndefined();
    expect(ex.requests[0].due).toBe('2026-12-30');
  });
});

describe('47차 받은 공문 목록', () => {
  it('R47-I2 같은 공문(같은 문서번호)을 HWPX·PDF 두 파일로 넣으면 한 줄로 (기한 배지·접수대장에 두 번 세지 않는다)', async () => {
    r47Env('i2');
    const { inboxAdd, inboxList } = await import(`${SRC}/core/inbox/index.ts`);
    const dir = join(__dirname, '..', 'samples');
    const r = await inboxAdd([join(dir, '1-받은공문_도민체육대회 참가 협조 요청.hwpx'), join(dir, '1-받은공문_도민체육대회 참가 협조 요청.pdf')]);
    expect(r.failed).toEqual([]);
    expect(r.items[0].doc_number).toBeTruthy();
    expect(r.items[0].doc_number).toBe(r.items[1].doc_number);
    const { items } = await inboxList();
    expect(items.filter((x: { doc_number?: string }) => x.doc_number === r.items[0].doc_number)).toHaveLength(1);
  }, 60_000);

  it('R47-I3 그림 글자 다시 읽기(OCR)는 공문 끝(시행 줄) 뒤 붙임 그림까지 읽지 않는다', async () => {
    const env = r47Env('i3');
    const { ocrModelsReady } = await import(`${SRC}/core/system/index.ts`);
    expect(ocrModelsReady()).toBe(true);
    const sharp = (await import('sharp')).default;
    const img = async (t: string) => (await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="160"><rect width="100%" height="100%" fill="#fff"/><text x="20" y="100" font-size="44" font-family="Apple SD Gothic Neo, Malgun Gothic, NanumGothic, sans-serif">${t}</text></svg>`)).png().toBuffer()).toString('base64');
    const photos: string[] = [];
    for (let i = 0; i < 8; i++) photos.push(`![사진 ${i + 1}](data:image/png;base64,${await img(`현장 사진 ${i + 1}번`)})`);
    const md = ['가온도', `![로고](data:image/png;base64,${await img('가온도')})`, '수신 가온시장(총무과장)', '제목 사진 자료 제출 요청',
      '1. 사진 자료를 11. 30.(월)까지 제출하여 주시기 바랍니다.', '끝.', '가온도지사', '시행 총무과-100 (2026. 11. 20.)', '붙임 사진대지', ...photos].join('\n\n');
    const p = join(env.work, '사진 공문.hwpx');
    writeFileSync(p, Buffer.from(await markdownToHwpx(md)));
    const { inboxAdd } = await import(`${SRC}/core/inbox/index.ts`);
    seen.length = 0;
    const r = await inboxAdd([p]);
    expect(r.items[0].due).toBe('2026-11-30');
    // 공문 끝 앞 그림(기관 상징)만 읽고 붙임 사진 8장은 읽지 않는다 (extractInbox 가 시행 줄 뒤를 버리는데도 다 읽었다)
    const ocr = seen.filter((s) => s.ocr === 'force' || s.ocr === 'image');
    expect(ocr.length).toBeGreaterThan(0);
    expect(ocr.length).toBeLessThanOrEqual(1);
    expect(ocr.map((s) => s.markdown).join('\n')).not.toMatch(/현장\s*사진/);
  }, 120_000);
});

/** 97차 6회: 같은 이름을 고른 두 작업이 겹칠 때 (다른 폴더의 같은 이름 문서 둘을 본창과 문서 카드 창, 앱과 MCP 엔진에서 함께 돌림).
 *  5회차가 이름 잡기(claim)를 넣은 기능마다 동시 호출로 확인하고, 이름을 잡지 않던 자리(쪽 뽑기·쪽을 그림으로·명부 여러 장·변환 그림 폴더·
 *  문서 편집 첫 저장)를 본다 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import sharp from 'sharp';
import { markdownToHwpx } from 'kordoc';
import { PDFDocument } from 'pdf-lib';
import { startFakeOpenAi, lastUser, type FakeServer } from './ai-fake-server.js';
import { call, makePng, sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn(), sendToken: vi.fn() }));

import { updateSettings } from '../src/infra/config.js';
import { ocrModelsReady } from '../src/core/system/index.js';

let env: ReturnType<typeof setupEnv>;
let fake: FakeServer;
const WHO = ['가', '나'];
/** 가/이름, 나/이름 */
const twin = (name: string) => WHO.map((d) => join(env.work, d, name));
let forms: string[]; let pdfs: string[]; let photos: string[]; let pics: string[]; let withImages: string[]; let rosters: string[]; let notes: string[];
let stamp: string;

beforeAll(async () => {
  env = setupEnv();
  for (const d of WHO) mkdirSync(join(env.work, d), { recursive: true });
  forms = twin('신청서.hwpx');
  for (const [i, f] of forms.entries()) writeFileSync(f, Buffer.from(await markdownToHwpx(`# 신청서\n\n신청인 ${WHO[i]}온 (인)\n\n| 구분 | 내용 |\n| --- | --- |\n| 성명 | ${WHO[i]}온 |\n| 부서 | 총무과 |\n`)));
  stamp = join(env.work, '도장.png');
  writeFileSync(stamp, await makePng(200, 200, '印'));
  // 쪽 수가 다른 PDF 둘 (1쪽·2쪽)
  pdfs = twin('문서.pdf');
  for (const [i, f] of pdfs.entries()) {
    const doc = await PDFDocument.create();
    for (let n = 0; n <= i; n++) doc.addPage([300 + 100 * i, 400]);
    writeFileSync(f, await doc.save());
  }
  // 줄일 사진이 든 PDF 둘 (사진 크기가 다르다)
  photos = twin('사진.pdf');
  for (const [i, f] of photos.entries()) {
    const w = 1600 + 400 * i; const px = Buffer.alloc(w * 1200 * 3);
    for (let k = 0; k < px.length; k++) px[k] = (k * 2654435761) >>> 24;
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    page.drawImage(await doc.embedJpg(await sharp(px, { raw: { width: w, height: 1200, channels: 3 } }).jpeg({ quality: 95 }).toBuffer()), { x: 50, y: 300, width: 495, height: 363 });
    writeFileSync(f, await doc.save());
  }
  pics = twin('글자.png');
  for (const [i, f] of pics.entries()) writeFileSync(f, await makePng(640, 160, i ? 'GAON 2027' : 'KORDOC 2026'));
  // 그림이 든 한글 문서 둘 (그림 수가 다르다: 1장·2장)
  withImages = twin('사진첩.hwpx');
  for (const [i, f] of withImages.entries()) {
    const src = Array.from({ length: i + 1 }, (_, n) => { const p = join(env.work, WHO[i], `p${n}.png`); return p; });
    for (const [n, p] of src.entries()) writeFileSync(p, await sharp({ create: { width: 40 + 10 * n, height: 30, channels: 3, background: i ? '#00f' : '#f00' } }).png().toBuffer());
    const made = await call<{ output_path: string }>('images_to_hwpx', { paths: src, output_path: join(env.work, WHO[i], '만든 사진첩.hwpx') });
    copyFileSync(made.output_path, f);
  }
  rosters = twin('명단.csv');
  for (const [i, f] of rosters.entries()) writeFileSync(f, `성명,부서\n${WHO[i]}하나,총무과\n${WHO[i]}두리,재무과\n`);
  notes = twin('계획.md');
  for (const [i, f] of notes.entries()) writeFileSync(f, `# ${WHO[i]} 계획\n\n- 일시: 2026. 4. 1${i}.\n- 장소: ${WHO[i]}온 회관\n`);
  fake = await startFakeOpenAi({ reply: (b) => JSON.stringify({ 일시: lastUser(b).includes('가 계획') ? '2026. 4. 10.' : '2026. 4. 11.', 장소: '회관' }) });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
}, 120_000);
afterAll(async () => { await fake?.close(); });

/** 두 호출을 함께 띄운다 */
const both = <T>(method: string, params: (i: number) => Record<string, unknown>) => Promise.all([0, 1].map((i) => call<T>(method, params(i))));
/** 서로 다른 파일로 남고, 빈 파일이 아니다 */
const distinct = (paths: Array<string | null | undefined>) => {
  expect(paths.every((p) => typeof p === 'string' && p)).toBe(true);
  expect(new Set(paths).size).toBe(2);
  for (const p of paths) expect(statSync(p!).size).toBeGreaterThan(0);
};
const empties = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && statSync(join(e.parentPath, e.name)).size === 0).map((e) => e.name);

describe('이름을 잡는 기능: 두 결과가 다른 이름으로 남는다', () => {
  it('날인', async () => {
    distinct((await both<{ output_path: string }>('seal', (i) => ({ path: forms[i], image_path: stamp, anchor: '(인)' }))).map((r) => r.output_path));
  }, 60_000);
  it('표 뽑기', async () => {
    distinct((await both<{ output_path: string }>('tables_extract', (i) => ({ path: forms[i], format: 'xlsx' }))).map((r) => r.output_path));
  }, 60_000);
  it('용량 줄이기', async () => {
    distinct((await both<{ output_path: string }>('pdf_shrink', (i) => ({ path: photos[i], level: 'normal' }))).map((r) => r.output_path));
  }, 120_000);
  it('취합', async () => {
    distinct((await both<{ output_path: string }>('collect_run', (i) => ({ paths: [forms[i]], fields: ['성명'] }))).map((r) => r.output_path));
  }, 60_000);
  it.skipIf(!ocrModelsReady())('OCR 글', async () => {
    distinct((await both<{ output_path: string }>('ocr', (i) => ({ input_path: pics[i], engine: 'local' }))).map((r) => r.output_path));
  }, 120_000);
  it('AI 항목 뽑기', async () => {
    distinct((await both<{ output_path: string }>('ai_extract', (i) => ({ paths: [notes[i]], columns: ['일시', '장소'] }))).map((r) => r.output_path));
  }, 60_000);
  it('그림 뽑기: 폴더가 갈리고 그림 수가 맞다', async () => {
    const r = await both<{ output_dir: string; count: number }>('extract_images', (i) => ({ path: withImages[i] }));
    expect(new Set(r.map((x) => x.output_dir)).size).toBe(2);
    for (const x of r) expect(readdirSync(x.output_dir)).toHaveLength(x.count);
  }, 60_000);
  it('잡았다가 실패하면 빈 파일을 남기지 않는다', async () => {
    expect(empties(env.out)).toEqual([]);
  });
});

describe('이름을 잡지 않던 자리', () => {
  it('쪽 뽑기', async () => {
    const r = await both<{ output_path: string }>('pdf_extract_pages', (i) => ({ input_path: pdfs[i], pages: '1' }));
    distinct(r.map((x) => x.output_path));
  }, 60_000);
  it('쪽 빼기', async () => {
    const two = twin('두쪽.pdf');
    for (const f of two) copyFileSync(pdfs[1], f);
    const r = await both<{ output_path: string }>('pdf_extract_pages', (i) => ({ input_path: two[i], pages: '1', mode: 'exclude' }));
    distinct(r.map((x) => x.output_path));
  }, 60_000);
  it('쪽을 그림으로 저장: 폴더가 갈리고 쪽 수만큼 든다', async () => {
    const r = await both<{ output_dir: string; files: string[] }>('pdf_to_images', (i) => ({ path: pdfs[i] }));
    expect(new Set(r.map((x) => x.output_dir)).size).toBe(2);
    r.forEach((x, i) => expect(readdirSync(x.output_dir)).toHaveLength(i + 1));
  }, 60_000);
  it('명부 여러 장: 폴더가 갈린다', async () => {
    // 같은 양식으로 다른 폴더의 같은 이름 명부 둘
    const r = await both<{ output_dir: string; outputs: string[] }>('mail_merge', (i) => ({ template_path: forms[0], data_path: rosters[i] }));
    expect(new Set(r.map((x) => x.output_dir)).size).toBe(2);
    for (const x of r) expect(readdirSync(x.output_dir).sort()).toEqual(x.outputs.map((o) => basename(o)).sort());
  }, 60_000);
  it('변환 그림 폴더: 확장자만 다른 결과 둘(md·html)이 그림 폴더 하나를 같이 쓰지 않는다', async () => {
    const r = await both<{ output_path: string }>('convert', (i) => ({ path: withImages[i], format: i ? 'html' : 'md', save: true, images: true }));
    distinct(r.map((x) => x.output_path));
    const dirs = r.map((x) => /(images\/[^/"]+)\/image_/.exec(readFileSync(x.output_path, 'utf-8'))?.[1]);
    expect(new Set(dirs.map((d) => decodeURIComponent(d!))).size).toBe(2);
    // 그림 수: 가 1장, 나 2장
    dirs.forEach((d, i) => expect(readdirSync(join(dirname(r[i].output_path), decodeURIComponent(d!)))).toHaveLength(i + 1));
  }, 60_000);
  it('문서 편집 첫 저장(fresh)', async () => {
    const s = await Promise.all(forms.map((f) => call<{ session_id: string }>('edit_open', { input_path: f })));
    const out = join(env.out, '신청서_편집.hwpx');
    const r = await Promise.all(s.map((x) => call<{ output_path: string; backup_path?: string }>('edit_save', { session_id: x.session_id, output_path: out, fresh: true })));
    distinct(r.map((x) => x.output_path));
    expect(r.map((x) => x.backup_path)).toEqual([undefined, undefined]);
  }, 60_000);
  it('빈 파일이 남지 않는다', async () => {
    expect(empties(env.out)).toEqual([]);
  });
});

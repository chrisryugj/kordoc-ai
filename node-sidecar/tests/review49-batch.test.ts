/** 49차 리뷰: 일괄 진행 알림의 수(시작할 때 100%로 보이지 않게)·우리 서식 맞추기 둘이 함께 돌 때 같은 결과 이름 */

import { describe, it, expect, beforeAll } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { tempDir } from './tmp-dirs.js';
import { reload } from '../src/infra/config.js';
import { convertBatch } from '../src/core/converter/index.js';
import { toHwpxBatch } from '../src/core/to-hwpx/index.js';
import { styleApply, styleExtract, styleSave } from '../src/core/style/index.js';
import { parse } from 'kordoc';

const base = tempDir('kordoc-r49-batch-');
const docs = join(base, 'docs');
const out = join(base, 'out');
const hwpx = async (md: string) => new Uint8Array(await markdownToHwpx(md));
let n = 0;
const fresh = (tag: string) => { const d = join(out, `${tag}-${++n}`); mkdirSync(d, { recursive: true }); return d; };

beforeAll(() => {
  const data = join(base, 'appdata');
  for (const d of [docs, out, data]) mkdirSync(d, { recursive: true });
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ convert: { output_dir: out, ocr: 'off' }, org: { name: '가온시' } }));
  process.env.KORDOC_AI_DATA_DIR = data;
  reload();
});

/** stdout 진행 알림을 잡아 화면 Working 이 보일 % 로 */
async function capture(fn: () => Promise<unknown>) {
  const seen: Array<{ pct: number; item: boolean; message: string }> = [];
  const w = process.stdout.write.bind(process.stdout);
  (process.stdout as unknown as { write: unknown }).write = (s: unknown) => {
    if (typeof s === 'string' && s.includes('"method":"progress"')) {
      const p = JSON.parse(s).params as { current: number; total: number; message: string; item?: unknown };
      seen.push({ pct: p.total > 0 ? Math.round((p.current / p.total) * 100) : -1, item: !!p.item, message: p.message });
      return true;
    }
    return w(s as string);
  };
  try { await fn(); } finally { (process.stdout as unknown as { write: unknown }).write = w; }
  return seen;
}

describe('G1. 일괄 진행 알림', () => {
  it('일괄 변환: 파일을 시작할 때는 끝낸 수로 알려, 끝난 파일 알림 전에 100% 가 나오지 않는다', async () => {
    const a = join(docs, 'g1-a.hwpx');
    const b = join(docs, 'g1-b.txt');
    writeFileSync(a, await hwpx('# 가온시 회의 결과\n\n가온시 시청 회의실에서 열림'));
    writeFileSync(b, '가온시 공지\n두 번째 줄');
    const seen = await capture(() => convertBatch({ paths: [a, b], format: 'md', output_dir: fresh('g1') }, new AbortController().signal));
    expect(seen.filter((s) => !s.item && s.pct >= 100).map((s) => `${s.message} ${s.pct}%`)).toEqual([]);
    // 끝난 파일 알림은 끝낸 수 그대로 (마지막이 100%)
    expect(seen.filter((s) => s.item).map((s) => s.pct)).toEqual([50, 100]);
  });

  it('한 파일 한글로 바꾸기: 시작 알림은 0%', async () => {
    const p = join(docs, 'g1-c.txt');
    writeFileSync(p, '가온시 안내\n문서 한 장');
    const seen = await capture(() => toHwpxBatch({ paths: [p], output_dir: fresh('g1b') }, new AbortController().signal));
    expect(seen.filter((s) => !s.item).map((s) => s.pct)).toEqual([0]);
  });
});

describe('N1b. 우리 서식 맞추기 둘이 함께 돌 때', () => {
  it('다른 폴더의 같은 이름 원본을 같은 결과 폴더로 맞춰도 결과 두 개가 다른 이름으로 다 남는다', async () => {
    const a = join(docs, 'n1', 'a');
    const b = join(docs, 'n1', 'b');
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    writeFileSync(join(a, '보고서.hwpx'), await hwpx('# 가온시 총무과 보고\n\n총무과 내용 가'));
    writeFileSync(join(b, '보고서.hwpx'), await hwpx('# 가온시 안전과 보고\n\n안전과 내용 나'));
    const sample = join(docs, 'n1-sample.hwpx');
    writeFileSync(sample, await hwpx('# 가온시 계획\n\n## 추진 배경\n\n- 가온시 안전 점검\n  - 하천 산책로'));
    const { format } = await styleExtract(sample);
    const entry = await styleSave({ name: `r49-${Date.now()}`, format });
    const dir = fresh('n1b');
    const s = new AbortController().signal;
    const [ra, rb] = await Promise.all([
      styleApply({ source_paths: [join(a, '보고서.hwpx')], style_id: entry.id, output_dir: dir }, s),
      styleApply({ source_paths: [join(b, '보고서.hwpx')], style_id: entry.id, output_dir: dir }, s),
    ]);
    const pa = ra.results[0].output_path!;
    const pb = rb.results[0].output_path!;
    expect(pa).not.toBe(pb);
    const text = async (p: string) => { const r = await parse(readFileSync(p)); return r.success ? r.markdown : ''; };
    expect(await text(pa)).toContain('총무과');
    expect(await text(pb)).toContain('안전과');
  }, 60_000);
});

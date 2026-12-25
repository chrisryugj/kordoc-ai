/** 58차 리뷰: 우리 기관 문서 모음
 *  L4 같은 문서의 HWP·HWPX 를 따로 동시에 넣으면 넣기마다 시작할 때 읽은 목록과만 견줘 둘 다 들어갔다 → 목록에 합칠 때 줄 지문으로도 견준다
 *  L5 줄 지문·표현 후보가 목록(index.json)에 들어 4,000건에서 173MB·견주기 369ms·2GB → 목록 밖 파일로, 견주기는 지문 색인으로.
 *     옛 목록은 읽을 때 옮기고(옮기지 못하면 목록에 그대로), 깨진 목록·모르는 갈래 보존 규칙은 그대로 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { orgCorpusAdd, orgCorpusList, orgCorpusReference, orgCorpusSet } from '../src/core/org-corpus/index.js';
import { findSame, indexDoc, newIndex } from '../src/core/org-corpus/text.js';
import { rhwpConvert } from '../src/core/render/rhwp.js';
import { budget } from './cpu-time.js';

const report = (title: string) => `# ${title}

## 추진 배경

□ 시민 불편 해소 필요
  ㅇ 관련 민원 해마다 늘어남
    - 2025년 민원 120건

## 추진 계획

□ 추진 일정: 2026. 11.
  ㅇ 처리 기간 단축

※ 소요 예산은 기정 예산으로 집행함
`;

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe('L4 같은 문서의 HWP·HWPX 동시 넣기', () => {
  it('따로 동시에 넣어도 하나만 들어가고 다른 하나는 이미 넣은 문서로 알린다', async () => {
    const hwpx = new Uint8Array(await markdownToHwpx(report('민원 처리 개선 보고'), { gongmun: { preset: 'report' } }));
    const a = join(env.work, '보고.hwpx');
    const b = join(env.work, '보고.hwp');
    writeFileSync(a, hwpx);
    writeFileSync(b, await rhwpConvert(hwpx, 'hwp'));
    const [ra, rb] = await Promise.all([orgCorpusAdd([a]), orgCorpusAdd([b])]);
    expect(ra.added + rb.added).toBe(1);
    expect([...ra.skipped, ...rb.skipped].map((s) => s.reason)).toEqual([expect.stringMatching(/이미 넣은 문서입니다/)]);
    expect((await orgCorpusList()).docs.length).toBe(1);
  }, 120_000);
});

/** 옛 판 목록(index.json 에 줄 지문·표현 후보가 든 꼴) */
const h = (s: string) => createHash('sha1').update(s).digest('hex');
function legacyDoc(i: number, kind = 'report', shared = '가온시는 문서 업무 시간을 줄이려고 표준 서식을 도입한다') {
  return {
    id: h(`doc${i}`).slice(0, 12), path: `/tmp/x${i}.hwpx`, name: `x${i}.hwpx`, title: `가온시 업무 보고 ${i}`, kind, added_at: '2026-12-01T00:00:00Z', sha1: h(`doc${i}`),
    prints: Array.from({ length: 400 }, (_, k) => h(`${i}:${k}`).slice(0, 8)), whole: h(`w${i}`).slice(0, 16),
    summary: '보고서', skeleton: ['□ 추진 배경', '□ 추진 계획'],
    lines: [shared, ...Array.from({ length: 399 }, (_, k) => `가온시 ${i}번 문서의 ${k}번째 표현 후보 줄입니다`)],
    rich: 3,
  };
}
const corpusDir = () => join(env.data, 'org-corpus');
function writeLegacy(docs: ReturnType<typeof legacyDoc>[], extra: Record<string, unknown> = {}): void {
  mkdirSync(join(corpusDir(), 'files'), { recursive: true });
  for (const d of docs) writeFileSync(join(corpusDir(), 'files', `${d.id}.hwpx`), 'PK');
  writeFileSync(join(corpusDir(), 'index.json'), JSON.stringify({ version: 1, docs, exemplars: { report: docs[0].id }, ...extra }, null, 1));
}
/** 옮기기는 읽은 뒤 잠금 줄에서 돈다: 목록에서 지문이 빠질 때까지 기다린다 */
async function migrated(): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const t = readFileSync(join(corpusDir(), 'index.json'), 'utf8');
    if (!t.includes('"prints"')) return t;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('목록을 옮기지 않았습니다');
}

describe('L5 줄 지문·표현 후보를 목록 밖으로', () => {
  it('옛 목록을 읽으면 지문·표현을 문서마다 목록 밖 파일로 옮기고, 모르는 갈래 문서·대표 견본·고른 표시는 그대로 둔다', async () => {
    env = setupEnv();
    const docs = [legacyDoc(1), legacyDoc(2), legacyDoc(3, 'future_kind')];
    writeLegacy(docs, { exemplars: { report: docs[0].id, future_kind: docs[2].id }, picked: ['future_kind'] });
    // 옮기기 전에도 참고는 목록의 값으로 만든다
    expect((await orgCorpusReference('report'))!.phrases).toContain('가온시는 문서 업무 시간을 줄이려고 표준 서식을 도입한다');
    const after = JSON.parse(await migrated());
    expect(after.docs.map((d: { id: string }) => d.id)).toEqual(docs.map((d) => d.id));
    expect(after.docs.some((d: Record<string, unknown>) => 'prints' in d || 'lines' in d)).toBe(false);
    expect(after.exemplars.future_kind).toBe(docs[2].id);
    expect(after.picked).toEqual(['future_kind']);
    for (const d of docs) {
      const t = JSON.parse(readFileSync(join(corpusDir(), 'text', `${d.id}.json`), 'utf8'));
      expect(t).toEqual({ prints: d.prints, lines: d.lines });
    }
    // 옮긴 뒤에도 참고·같은 문서 가르기는 목록 밖 파일로
    expect((await orgCorpusReference('report'))!.phrases).toContain('가온시는 문서 업무 시간을 줄이려고 표준 서식을 도입한다');
    // 새 판 목록을 읽은 옛 판이 빈 배열을 적어도 목록 밖 파일을 비우지 않는다
    const c = JSON.parse(readFileSync(join(corpusDir(), 'index.json'), 'utf8'));
    for (const d of c.docs) { d.prints = []; d.lines = []; }
    writeFileSync(join(corpusDir(), 'index.json'), JSON.stringify(c));
    expect((await orgCorpusReference('report'))!.phrases).toContain('가온시는 문서 업무 시간을 줄이려고 표준 서식을 도입한다');
  }, 60_000);

  it('목록에 없는 한 시간 넘은 글 파일은 사본처럼 치우고, 깨진 목록을 옮긴 동안은 둔다', async () => {
    env = setupEnv();
    writeLegacy([legacyDoc(1)]);
    await orgCorpusList();
    await migrated();
    const orphan = join(corpusDir(), 'text', 'abcdef012345.json');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    writeFileSync(orphan, '{}');
    utimesSync(orphan, old, old);
    const kept = join(corpusDir(), 'text', `${legacyDoc(1).id}.json`);
    utimesSync(kept, old, old);
    writeFileSync(join(corpusDir(), 'index.json'), '{"version":1,"docs":[');
    expect((await orgCorpusList()).notice).toMatch(/사본은 그대로/);
    expect(existsSync(orphan)).toBe(true);
    expect(existsSync(kept)).toBe(true);
    writeLegacy([legacyDoc(1)]);
    await orgCorpusList();
    await migrated();
    await orgCorpusSet({ id: legacyDoc(1).id, exemplar: true });
    await orgCorpusList();
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(kept)).toBe(true);
  }, 60_000);

  it('목록 크기는 문서 수만큼만 늘고(문서당 2KB 아래), 같은 문서 견주기는 문서 수를 두 배로 해도 시간이 늘지 않는다', async () => {
    env = setupEnv();
    writeLegacy(Array.from({ length: 300 }, (_, i) => legacyDoc(i)));
    const before = statSync(join(corpusDir(), 'index.json')).size;
    await orgCorpusList();
    await migrated();
    const size = statSync(join(corpusDir(), 'index.json')).size;
    expect(size / 300).toBeLessThan(2048);
    expect(size).toBeLessThan(before / 10);

    const timeFind = (n: number) => {
      const ix = newIndex();
      for (let i = 0; i < n; i++) indexDoc(ix, `d${i}`, Array.from({ length: 400 }, (_, k) => h(`${i}:${k}`).slice(0, 8)), h(`w${i}`));
      const probe = Array.from({ length: 400 }, (_, k) => h(`new:${k}`).slice(0, 8));
      const same = Array.from({ length: 400 }, (_, k) => h(`${n - 1}:${k}`).slice(0, 8));
      const t = performance.now();
      for (let r = 0; r < 200; r++) findSame(ix, probe, 'x');
      const ms = performance.now() - t;
      expect(findSame(ix, same, 'y')).toBe(`d${n - 1}`);
      return ms;
    };
    const a = timeFind(1000);
    const b = timeFind(2000);
    // 문서마다 견주면 두 배 (4,000건에 한 건 369ms)
    expect(b).toBeLessThan(a * 1.5 + budget(20));
  }, 120_000);
});

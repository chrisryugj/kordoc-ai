/** 97차 k30: 편집 보조 "점검"의 지적을 누르면 편집기에서 그 글을 찾아간다(중계 페이지 host.js `find`).
 *  찾기는 본문 문단만 보았다. 표기법 검사가 읽는 글(GetTextFile)에는 표 칸·글상자의 글도 들어 있어,
 *  표 안의 지적을 누르면 "편집기에서 그 글자를 찾지 못했습니다"만 떴다(앱 예제 보고서는 글 56줄 가운데 31줄이 표 칸이다).
 *  → 본문에 없으면 표 칸·글상자 안에서 찾아 그 표가 놓인 본문 문단 자리를 돌려준다 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import * as ops from '../studio-plugin/kordoc-ai-ops.mjs';
import { lintWithText } from '../src/core/gongmun/lint.js';

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});

/** host.js 의 findPlace 를 그 글 그대로 (중계 페이지는 브라우저에서만 돈다) */
// Windows 에서 내려받은 저장소는 줄 끝이 \r\n 이라 아래 정규식이 함수를 찾지 못했다
const hostJs = readFileSync(join(__dirname, '..', 'editor-host', 'host.js'), 'utf8').replace(/\r\n/g, '\n');
const src = /\nfunction findPlace\(d, needle\) \{[\s\S]*?\n\}\n/.exec(hostJs)?.[0];
type Place = { section: number; paragraph: number; inside?: boolean } | null;
const findPlace = (d: HwpDocument, needle: string): Place => {
  if (!src) throw new Error('host.js 에 findPlace 가 없습니다');
  return new Function('d', 'needle', `${src}; return findPlace(d, needle);`)(d, needle) as Place;
};

const sample = (name: string) => new HwpDocument(new Uint8Array(readFileSync(join(__dirname, '..', 'samples', name))));
/** 편집기가 표기법 검사에 넘기는 글 (스튜디오 hwpctrl GetTextFile("TEXT") 과 같은 풀이) */
const editorText = (d: HwpDocument) => String(JSON.parse((d as unknown as { getTextFileText(): string }).getTextFileText()))
  .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/\r\n/g, '\n');

describe('97차 k30: 편집기에서 지적한 글 찾기', () => {
  it('본문 문단의 글은 그 문단으로', () => {
    const d = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
    const at = findPlace(d, '한마음 체육대회 참가 협조 요청');
    expect(at).not.toBeNull();
    expect(at!.inside).toBeUndefined();
    const n = d.getParagraphLength(at!.section, at!.paragraph);
    expect(d.getTextRange(at!.section, at!.paragraph, 0, n)).toContain('한마음 체육대회 참가 협조 요청');
  });

  it('표 칸의 글은 그 표가 놓인 본문 문단으로 (종전: 찾지 못함)', () => {
    const d = sample('4-보고서_디지털 행정 혁신 추진계획.hwpx');
    // 제목이 표 칸 안에 있다: 본문 문단에는 없다
    const title = '2026 가온시 디지털 행정 혁신 추진계획';
    expect(editorText(d)).toContain(title);
    const at = findPlace(d, title);
    expect(at).toMatchObject({ section: 0, inside: true });
    // 그 문단에 표가 있다
    expect(() => d.getTableDimensions(at!.section, at!.paragraph, 0)).not.toThrow();
  });

  it('문서에 없는 글은 null', () => {
    expect(findPlace(sample('4-보고서_디지털 행정 혁신 추진계획.hwpx'), '가온시에 없는 글 12345')).toBeNull();
  });

  it('표 칸에 든 표기법 지적도 모두 찾아간다', async () => {
    const d = sample('3-민원서류_정보공개 청구서.hwpx');
    const table = (ops.outline(d, { count: 100000 }).blocks as Array<{ tables?: Array<{ id: string }> }>).find((b) => b.tables?.length)!.tables![0].id;
    ops.fillCells(d, { table, cells: [{ row: 1, col: 1, text: '2026.10.5까지 13시30분에 제출' }] });
    const r = await lintWithText({ text: editorText(d), numbers: true });
    const picked = r.findings.filter((f) => f.excerpt && '2026.10.5까지 13시30분에 제출'.includes(f.excerpt));
    expect(picked.length).toBeGreaterThan(0);
    for (const f of r.findings) if (f.excerpt) expect(findPlace(d, f.excerpt.trim()), f.excerpt).not.toBeNull();
    for (const f of picked) expect(findPlace(d, f.excerpt!.trim())).toMatchObject({ inside: true });
  }, 60000);
});

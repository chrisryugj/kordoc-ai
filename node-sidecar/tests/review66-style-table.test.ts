/** 66차: 견본에서 가장 큰 표의 본문 칸이 비어 있으면(빈 양식 표·결재 칸) 본문 글자 모양을 잴 수 없어 빈 정의를 넘겼고,
 *  kordoc 이 그것을 10pt·첫 글꼴(함초롬바탕)로 써서 결과의 모든 표 본문이 그 모양이 됐다 */
import { beforeAll, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { setupEnv } from './doc-helpers.js';
import { extractStyle } from '../src/core/style/extract.js';
import { generateStyled } from '../src/core/style/apply.js';

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

/** 표 칸 글 → 글자 크기(pt)·한글 글꼴 이름 */
async function cellShapes(bytes: Uint8Array, first: string): Promise<Array<{ text: string; pt: number; font: string }>> {
  const zip = await JSZip.loadAsync(bytes);
  const header = await zip.file('Contents/header.xml')!.async('string');
  const sec = await zip.file('Contents/section0.xml')!.async('string');
  const faces = new Map([...(/<hh:fontface lang="HANGUL"[\s\S]*?<\/hh:fontface>/.exec(header)?.[0] ?? '').matchAll(/<hh:font id="(\d+)" face="([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const at = sec.indexOf(`<hp:t>${first}</hp:t>`);
  const tbl = sec.slice(sec.lastIndexOf('<hp:tbl', at), sec.indexOf('</hp:tbl>', at));
  return [...tbl.matchAll(/<hp:tc\b[\s\S]*?<\/hp:tc>/g)].map((m) => {
    const cp = /<hp:run charPrIDRef="(\d+)"[^>]*>\s*<hp:t>/.exec(m[0])?.[1];
    const def = new RegExp(`<hh:charPr id="${cp}" height="(\\d+)"[\\s\\S]*?<hh:fontRef hangul="(\\d+)"`).exec(header);
    return { text: (m[0].match(/<hp:t>([^<]*)<\/hp:t>/g) ?? []).map((x) => x.replace(/<\/?hp:t>/g, '')).join(''), pt: Number(def?.[1]) / 100, font: faces.get(def?.[2] ?? '') ?? '' };
  });
}

it('견본 표 본문 칸이 비었으면 결과 표 본문을 10pt 함초롬바탕으로 만들지 않는다', async () => {
  const sample = join(env.work, '견본.hwpx');
  const md = '# 견본 보고\n\n- 추진 배경\n  - 이용자가 늘어 자리가 모자람\n- 추진 계획\n  - 열람석 늘림\n\n| 구분 | 담당 | 비고 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n';
  writeFileSync(sample, Buffer.from(await markdownToHwpx(md, { gongmun: { preset: 'report', bodyPt: 15, sizes: { table: 13 } }, warnings: [] })));
  const { format } = await extractStyle(sample);
  expect(format.table?.body.pt).toBeUndefined();
  const r = await generateStyled(format, '# 내용\n\n- 첫째 항목\n  - 세부\n\n| 시설 | 수 | 담당 |\n| --- | --- | --- |\n| 산책로 | 8곳 | 안전과 |\n| 지하차도 | 4곳 | 도로과 |\n');
  const cells = await cellShapes(r.bytes, '시설');
  const body = cells.filter((c) => !['시설', '수', '담당'].includes(c.text));
  expect(body).toHaveLength(6);
  for (const c of body) {
    expect(c.pt, c.text).not.toBe(10);
    expect(c.font, c.text).not.toBe('함초롬바탕');
  }
  // 머리 줄은 견본에서 잰 모양 그대로
  expect(cells.find((c) => c.text === '시설')).toMatchObject({ pt: format.table!.header.pt, font: format.table!.header.font });
}, 60_000);

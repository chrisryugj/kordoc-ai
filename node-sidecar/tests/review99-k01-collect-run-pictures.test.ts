/** 같은 서식 문서를 엑셀로 모으기(collect_fields·collect_run): 그림 칸 글("![image](image_002.bmp)")이 칸 이름과 값에 그대로 나왔다.
 *  97차 k40 이 문서 수합(collect_gather)에서만 뺐다. 두 길이 같은 함수(extract/index.ts withoutPictures)를 쓴다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { withoutPictures } from '../src/core/extract/index.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

async function sheet(path: string): Promise<string[][]> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  return [...xml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map((rm) => [...rm[1].matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map((m) => /<t[^>]*>([\s\S]*?)<\/t>/.exec(m[1] ?? '')?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(m[1] ?? '')?.[1] ?? ''));
}
// 문서에 글로 적어 두면 읽은 칸 글이 그림 칸과 같은 꼴이 된다
const PIC = (k: number) => `\\!\\[image\\]\\(image_00${k}.bmp\\)`;

describe('같은 서식 문서를 엑셀로 모으기: 그림 칸', () => {
  it('칸 이름과 값에 그림 글이 없고, 글이 함께 든 칸은 글만 남는다', async () => {
    const paths: string[] = [];
    for (const [i, dept] of ['총무과', '세무과'].entries()) {
      const p = join(env.work, `신청서_${dept}.hwpx`);
      writeFileSync(p, Buffer.from(await markdownToHwpx(`| 부서명 | ${dept} | 담당자 | 김${dept[0]}온 |\n| --- | --- | --- | --- |\n| 결재일 | 07/1${i + 4}<br>${PIC(2)} | 서명 | ${PIC(3)} |\n| 참석 인원 | ${i + 3} | 건의 | 꼭 반영! (image 파일 첨부) |\n`, {})));
      paths.push(p);
    }
    const found = await call<{ fields: Array<{ label: string; count: number }> }>('collect_fields', { paths });
    const labels = found.fields.map((f) => f.label);
    expect(labels.join('\n')).not.toMatch(/image_/);
    expect(labels).toEqual(expect.arrayContaining(['부서명', '담당자', '결재일', '참석 인원', '건의']));

    const r = await call('collect_run', { paths, fields: ['부서명', '결재일', '참석 인원', '건의'] });
    const rows = await sheet(r.output_path);
    expect(rows[0].slice(1)).toEqual(['부서명', '결재일', '참석 인원', '건의']);
    expect(rows.slice(1).map((x) => x.slice(1))).toEqual([
      ['총무과', '07/14', '3', '꼭 반영! (image 파일 첨부)'],
      ['세무과', '07/15', '4', '꼭 반영! (image 파일 첨부)'],
    ]);
  }, 60_000);
});

describe('그림 칸 글 빼기(withoutPictures)', () => {
  it('그림뿐인 값은 "(그림)", 이름이 그림뿐인 칸은 뺀다', () => {
    expect(withoutPictures([
      { label: '서명', value: '!image (image_003.bmp)' },
      { label: '![image](image_004.png)', value: '가온시' },
      { label: '로고 [이미지: image_005.wmf]', value: '[이미지: image_005.wmf]' },
      { label: '건의', value: '꼭 반영! (image 파일 첨부)' },
    ])).toEqual([
      { label: '서명', value: '(그림)' },
      { label: '로고', value: '(그림)' },
      { label: '건의', value: '꼭 반영! (image 파일 첨부)' },
    ]);
  });
});

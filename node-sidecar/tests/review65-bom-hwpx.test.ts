/** 65차: 안의 XML 이 BOM 으로 시작하는 HWPX(다른 프로그램·스크립트가 다시 쓴 것)가 하나 섞이면 한글 합치기 전체가 영어 XML 오류로 실패했고,
 *  그런 문서는 나누기도 되지 않았다 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let a: string;
let b: string;
let bom: string;

async function doc(name: string, text: string, withBom: boolean): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(`${text} 하나\n\n${text} 둘\n\n${text} 셋`));
  const sec = 'Contents/section0.xml';
  // 마지막 문단 앞에서 쪽을 나눈다 (나누기 시험용)
  const xml = await zip.file(sec)!.async('string');
  const at = xml.lastIndexOf('<hp:p ');
  zip.file(sec, xml.slice(0, at) + xml.slice(at).replace(/^<hp:p [^>]*>/, (tag) => tag.replace(/ pageBreak="[^"]*"/, '').replace('<hp:p', '<hp:p pageBreak="1"')));
  if (withBom) {
    for (const n of Object.keys(zip.files).filter((x) => /\.(?:xml|hpf)$/i.test(x))) {
      zip.file(n, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), await zip.file(n)!.async('nodebuffer')]));
    }
  }
  const path = join(env.work, name);
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));
  return path;
}

beforeAll(async () => {
  env = setupEnv();
  a = await doc('가.hwpx', '첫 문서', false);
  b = await doc('나.hwpx', '둘째 문서', false);
  bom = await doc('표지 붙은.hwpx', '표지 문서', true);
});

describe('XML 앞에 BOM 이 붙은 HWPX', () => {
  it('차례와 상관없이 합쳐지고 글이 다 들어간다', async () => {
    for (const [i, files] of [[a, bom, b], [bom, a, b]].entries()) {
      const r = await call('merge_files', { files, output_path: join(env.out, `합본${i}.hwpx`), mode: 'native' });
      expect(r.failed).toEqual([]);
      const md = await parse(readFileSync(r.output_path));
      for (const t of ['첫 문서 하나', '표지 문서 셋', '둘째 문서 셋']) expect(md.success && md.markdown).toContain(t);
    }
  });

  it('나누기도 된다', async () => {
    const r = await call('split_hangul', { path: bom, mode: 'pagebreak', output_dir: env.out });
    expect(r.output_files).toHaveLength(2);
    const last = await parse(readFileSync(r.output_files[1]));
    expect(last.success && last.markdown.trim()).toBe('표지 문서 셋');
  });
});

/** 원문에 글자 그대로 적힌 표지 꼴("<sup>"·"\$"·"\\"·"&amp;")이 든 한글 문서를 만든다.
 *  마크다운으로는 그 글자를 그대로 넣기 어려워, 자리표(@@이름@@)를 넣어 만든 뒤 본문 XML 에서 글자로 바꾼다 */

import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function literalHwpx(md: string, literal: Record<string, string>): Promise<Buffer> {
  const zip = await JSZip.loadAsync(Buffer.from(await markdownToHwpx(md)));
  for (const name of Object.keys(zip.files)) {
    if (!/section\d+\.xml$/.test(name)) continue;
    let s = await zip.file(name)!.async('string');
    for (const [k, v] of Object.entries(literal)) {
      if (!s.includes(k)) throw new Error(`자리표가 본문에 없습니다: ${k}`);
      s = s.split(k).join(xml(v));
    }
    zip.file(name, s);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

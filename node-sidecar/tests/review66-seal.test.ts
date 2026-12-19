/** 66차: 도장 찍기가 자리 글을 읽은 글 그대로 찾아, 한컴 기호(사설 영역 글자 U+F00E1 등)로 적은 "(인)" 을 못 찾았다
 *  (법령 서식 (인)의 약 40%). 못 찾으면 "(서명 또는 인)"·발신명의로 넘어가는데 받는 쪽 줄("수 신 ○○위원장")도 발신명의로 보아
 *  그 줄에 관인을 찍었다 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { setupEnv } from './doc-helpers.js';
import { seal } from '../src/core/hwpx-tools/index.js';

let env: ReturnType<typeof setupEnv>;
let img: string;
beforeAll(() => {
  env = setupEnv();
  img = join(env.work, '도장.png');
  writeFileSync(img, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
});

/** 마크다운으로 만든 HWPX 의 글 바꾸기 (본문 XML 에서) */
async function doc(name: string, md: string, swap?: [string, string]): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { warnings: [] }));
  if (swap) zip.file('Contents/section0.xml', (await zip.file('Contents/section0.xml')!.async('string')).replace(swap[0], swap[1]));
  const p = join(env.work, name);
  writeFileSync(p, await zip.generateAsync({ type: 'uint8array' }));
  return p;
}

/** 도장 그림이 든 문단의 글 */
async function sealedPara(path: string): Promise<string> {
  const x = await (await JSZip.loadAsync(readFileSync(path))).file('Contents/section0.xml')!.async('string');
  const at = x.indexOf('<hp:pic');
  const p = x.slice(x.lastIndexOf('<hp:p ', at), x.indexOf('</hp:p>', at)).replace(/<hp:pic[\s\S]*?<\/hp:pic>/g, '');
  return (p.match(/<hp:t>([^<]*)<\/hp:t>/g) ?? []).map((t) => t.replace(/<\/?hp:t>/g, '')).join('');
}

describe('도장 찍기 자리', () => {
  it('한컴 기호로 적은 (인)에 찍는다 (서명 또는 인 칸보다 먼저)', async () => {
    const path = await doc('기호 인.hwpx', '# 신청서\n\n대리인 (서명 또는 인)\n\n신청인 홍길동 ZZSEALZZ\n', ['ZZSEALZZ', '\u{F00E1}']);
    const r = await seal({ path, image_path: img, anchor: '(인)' });
    expect(r).toMatchObject({ placed: 1, anchor: '(인)' });
    expect(await sealedPara(r.output_path)).toContain('신청인 홍길동');
  });

  it('받는 쪽 줄(수신·귀하)은 발신명의로 보지 않는다', async () => {
    const path = await doc('수신만.hwpx', '수 신 가온시선거관리위원회위원장\n\n제목 협조 요청\n\n1. 자료를 보내 주시기 바랍니다.\n\n가온해양수산사무소장\n\n귀하\n');
    const r = await seal({ path, image_path: img, anchor: '(인)' });
    expect(r.placed).toBe(0);
    expect(r.reason).toMatch(/찾지 못해 찍지 않았습니다/);
  });

  it('글자로 적은 (인)과 발신명의는 그대로 찾는다', async () => {
    const plain = await seal({ path: await doc('글자 인.hwpx', '# 신청서\n\n신청인 홍길동 (인)\n'), image_path: img, anchor: '(인)' });
    expect(plain).toMatchObject({ placed: 1, anchor: '(인)' });
    const sender = await seal({ path: await doc('발신명의.hwpx', '수 신 내부결재\n\n제목 알림\n\n1. 알립니다.\n\n가온시장\n'), image_path: img, anchor: '(인)' });
    expect(sender).toMatchObject({ placed: 1, anchor: '장' });
  });
});

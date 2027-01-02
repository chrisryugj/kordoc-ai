/** 갈래마다 적어 둔 표지·목차·결재란 자리(gongmun_meta 의 parts)가 실제로 만든 문서와 같은지 */
import { beforeAll, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { PRESETS } from '../src/core/gongmun/index.js';
import { call, setupEnv } from './doc-helpers.js';
import type { GenerateParams } from '../src/types/rpc-contract.js';

const MD = '# 산책로 정비 계획\n\n## 추진 배경\n\n□ 이용 불편을 해소함\n\n## 추진 계획\n\n□ 노면을 정비함\n';
const ASKED = { cover: { org: '가온표지기관', date: '2026. 11. 5.' }, toc: true, approval: ['결재담당역', '결재과장역'] };

const body = async (p: Partial<GenerateParams>): Promise<string> => {
  const r = await call('generate_hwpx', { markdown: MD, preview_only: true, preview_hwpx: true, ...p }) as { preview_hwpx_b64: string };
  const zip = await JSZip.loadAsync(Buffer.from(r.preview_hwpx_b64, 'base64'));
  return (await Promise.all(Object.keys(zip.files).filter((n) => /section\d+\.xml$/.test(n)).map((n) => zip.file(n)!.async('string')))).join('');
};
/** 표지 기관명은 글자를 띄워 그리므로 빈칸 없이 본다 */
const has = (xml: string, text: string) => xml.replace(/<[^>]*>/g, '').replace(/\s/g, '').includes(text);
const paragraphs = (xml: string) => xml.match(/<hp:p[ >]/g)!.length;

beforeAll(() => { setupEnv(); });

describe('갈래마다 있는 자리', () => {
  it.each(PRESETS)('$label: 자리가 있다고 적은 것만 문서에 들어가고 처음 값도 같다', async ({ id: preset, parts }) => {
    const asked = await body({ preset, ...ASKED });
    expect({ cover: has(asked, '가온표지기관'), toc: has(asked, '목차'), approval: has(asked, '결재담당역') })
      .toEqual({ cover: parts.cover !== undefined, toc: parts.toc !== undefined, approval: parts.approval });
    const plain = await body({ preset }), noCover = await body({ preset, cover: false }), none = await body({ preset, cover: false, toc: false });
    expect({ cover: paragraphs(plain) > paragraphs(noCover), toc: has(plain, '목차') }).toEqual({ cover: !!parts.cover, toc: !!parts.toc });
    expect(has(none, '목차')).toBe(false);
  });

  it('gongmun_meta 가 화면에 자리를 함께 준다', async () => {
    const meta = await call('gongmun_meta') as { presets: Array<{ id: string; parts: unknown }> };
    expect(meta.presets.map((p) => [p.id, p.parts])).toEqual(PRESETS.map((p) => [p.id, p.parts]));
  });
});

/** 97차 3회: 법령 점검 (실제 공문 270건을 읽어 본 것)
 *  반각 낫표(｢｣, 한글 문자표의 반각 꼴)로 감싼 법령 인용을 읽지 못했다: "｢지방계약법｣ 제17조" 는 인용으로 세지 않고(점검 없이 지나감),
 *  "｢○○에 관한 법률｣ 시행령 제25조" 는 이름에 낫표가 섞여 현행 법령에서 찾지 못했다 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from './tmp-dirs.js';
// @ts-expect-error 타입 선언 없는 시험 도우미
import { startFakeDrf } from './law-fake-drf.mjs';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r97c-law-');
const { updateSettings } = await import('../src/infra/config.js');
const { findCitations } = await import('../src/core/law/cite.js');
const { lawCheck } = await import('../src/core/law/index.js');

let drf: Awaited<ReturnType<typeof startFakeDrf>>;
beforeAll(async () => {
  drf = await startFakeDrf();
  await updateSettings({ law: { oc: 'test-oc' }, privacy: { offline: false } } as never);
});
afterAll(async () => { await drf.close(); });

describe('반각 낫표 인용', () => {
  it('전각 낫표와 같은 인용으로 읽는다', () => {
    const half = findCitations('1. ｢지방계약법｣ 제17조(검사)에 의거 기성검사를 완료하였습니다.\n2. ｢ 가온 방제특별법｣ 제8조의4 및 ｢지방자치단체를 당사자로 하는 계약에 관한 법률｣ 시행령 제25조제1항제2호, 같은법 시행규칙 제30조제5호에 의함');
    const full = findCitations('1. 「지방계약법」 제17조(검사)에 의거 기성검사를 완료하였습니다.\n2. 「 가온 방제특별법」 제8조의4 및 「지방자치단체를 당사자로 하는 계약에 관한 법률」 시행령 제25조제1항제2호, 같은법 시행규칙 제30조제5호에 의함');
    expect(half.map((c) => [c.names, c.article])).toEqual(full.map((c) => [c.names, c.article]));
    expect(half.map((c) => [c.names[0], c.article])).toEqual([
      ['지방계약법', '제17조'],
      ['가온 방제특별법', '제8조의4'],
      ['지방자치단체를 당사자로 하는 계약에 관한 법률 시행령', '제25조제1항제2호'],
      ['지방자치단체를 당사자로 하는 계약에 관한 법률 시행규칙', '제30조제5호'],
    ]);
  });

  it('화면에 보이는 인용 글은 원문 글자 그대로', () => {
    expect(findCitations('｢지방계약법｣ 제17조에 의거')[0].texts[0]).toBe('｢지방계약법｣ 제17조');
  });

  it('가짜 법제처: 현행 법령과 견준다', async () => {
    const r = await lawCheck({ text: '1. ｢가온개인정보시험법｣ 제17조제1항제1호에 따라 정보주체의 동의를 받아 제공합니다.', ai: false }, undefined, { base: drf.base, today: '2026-12-20' });
    expect(r.citations.map((c) => [c.law, c.article, c.status])).toEqual([['가온개인정보시험법', '제17조제1항제1호', 'ok']]);
  });
});

/** 이의신청 결과 통지·행정심판 답변서 초안: 법에 정해진 항목이 빠지지 않는가 (행정기본법 제36조, 행정심판법 제24조) */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { parse } from 'kordoc';
import { lastUser, startFakeOpenAi, systemOf, type ChatBody, type FakeServer } from './ai-fake-server.js';
import { tempDir } from './tmp-dirs.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { draftDocument, withAppealRights, withSubmissionTail } from '../src/core/ai/draft.js';
import { APPEAL_RIGHTS } from '../src/core/ai/draft-guides.js';
import { trimmable } from '../src/core/ai/fit-pages.js';
import { generateHwpx, submissionTail } from '../src/core/gongmun/index.js';

const dir = tempDir('kordoc-ai-appeals-');
process.env.KORDOC_AI_DATA_DIR = dir;
const signal = () => new AbortController().signal;
const file = (name: string, text: string) => { const p = join(dir, name); writeFileSync(p, text); return p; };

let fake: FakeServer;
let reply: (b: ChatBody) => string = () => '';
beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: (b) => reply(b) });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false }, org: { name: '가온시', dept: '위생과' } });
});
afterAll(async () => { await fake.close(); });

const notice = file('처분서.md', '# 영업정지 처분 통지\n\n1. 식품위생법 제75조에 따라 영업정지 15일 처분을 합니다.\n2. 처분일: 2026. 10. 2.\n3. 이 처분에 이의가 있으면 이의신청이나 행정심판을 제기할 수 있습니다.');
const objection = file('신청.md', '# 이의신청서\n\n신청인 ○○○\n\n처분이 지나치게 무겁습니다. 처음 위반한 것입니다.');
const claim = file('청구.md', '# 행정심판청구서\n\n청구 취지: 영업정지 처분을 취소한다.\n\n청구 이유: 처음 위반한 것인데 처분이 무겁습니다.');

const ANSWER = `# 답변서

| 구분 | 내용 |
| --- | --- |
| 사건 | 2026-행심-○○ 영업정지 처분 취소청구 |
| 청구인 | ○○○ |
| 피청구인 | 가온시장 |

1. 청구 취지에 대한 답변
  가. "청구인의 청구를 기각한다."라는 재결을 구합니다.
2. 청구 이유에 대한 답변
  가. 처분의 경위
    1) 2026. 10. 2. 영업정지 15일 처분을 하였습니다.
  나. 처분의 근거와 이유
    1) 근거: 식품위생법 제75조
3. 결론
  가. 청구인의 청구는 기각되어야 합니다.`;
const TAIL = '\n\n2026. ○. ○.\n\n피청구인 가온시장\n\n가온도행정심판위원회 귀중';

describe('이의신청 결과 통지 초안', () => {
  it('이의신청서를 나중에 붙여도 첫 문서로 읽고, 빠진 불복 안내를 넣고, 확인할 것을 알린다', async () => {
    const before = fake.chats().length;
    reply = () => '# 영업정지 처분 이의신청 결과 알림\n\n수신 ○○○\n\n1. 영업정지 처분에 대한 이의신청 결과를 알려 드립니다.\n  가. 검토 결과: 기각\n2. 첫 위반이라는 점은 처분 기준에 이미 반영되어 있습니다.  끝.';
    const r = await draftDocument({ instruction: '기각', kind: 'objection', references: [notice, objection] }, signal());
    const body = fake.chats()[before];
    expect(systemOf(body)).toContain('[이의신청 결과 통지 지침]');
    expect(systemOf(body)).toContain('[기안문 형식]');
    expect(lastUser(body)).toContain('=== 이의신청서: 신청.md ===');
    expect(lastUser(body)).toContain('=== 참고 문서: 처분서.md ===');
    expect(r.markdown).toContain(`반영되어 있습니다.\n3. ${APPEAL_RIGHTS}\n  가. 대상이 되는 처분: ○○  끝.`);
    const note = (r as { note?: string }).note ?? '';
    expect(note).toContain('다른 기간이 있으면 고치세요');
    // 안내 문장의 90일은 참고 문서에 없어도 지어낸 숫자가 아니다
    expect(note).not.toContain('지시나 참고 문서에 없는');
  });

  it('안내가 이미 있으면 그대로, 붙임이 있으면 그 앞에 넣는다', () => {
    const has = '# 제목\n\n1. 알립니다.\n2. 90일 이내에 행정심판을 청구할 수 있습니다.  끝.';
    expect(withAppealRights(has)).toBe(has);
    expect(withAppealRights('# 제목\n\n1. 알립니다.\n\n붙임  1. 검토서 1부.  끝.')).toBe(`# 제목\n\n1. 알립니다.\n2. ${APPEAL_RIGHTS}\n  가. 대상이 되는 처분: ○○\n\n붙임  1. 검토서 1부.  끝.`);
  });

  it('이의신청서·심판청구서가 없으면 할 일을 알린다', async () => {
    await expect(draftDocument({ instruction: '기각', kind: 'objection' }, signal())).rejects.toThrow(/이의신청서를/);
    await expect(draftDocument({ instruction: '기각', kind: 'appeal' }, signal())).rejects.toThrow(/심판청구서를/);
  });
});

describe('행정심판 답변서 초안', () => {
  it('답변서 글 모양으로 쓰게 하고, 통지문 지침과 우리 기관 통지문 구성은 싣지 않는다', async () => {
    const before = fake.chats().length;
    reply = () => `${ANSWER}${TAIL}`;
    const r = await draftDocument({ instruction: '기각을 구함', kind: 'appeal', references: [notice, claim], org: true }, signal());
    const body = fake.chats()[before];
    expect(systemOf(body)).toContain('[답변서 형식]');
    expect(systemOf(body)).toContain('[행정심판 답변서 지침]');
    expect(systemOf(body)).not.toMatch(/\[통지문 형식\]|안내받는 사람이 할 일/);
    expect(lastUser(body)).toContain('=== 심판청구서: 청구.md ===');
    expect(lastUser(body)).toContain('행정심판 답변서 초안을 마크다운으로');
    expect(r.markdown.endsWith('가온도행정심판위원회 귀중')).toBe(true);
    // "끝." 이 없는 것은 답변서의 오류가 아니다: 고쳐 쓰기를 한 번 더 부르지 않는다
    expect(fake.chats().length).toBe(before + 1);
  });

  it('끝맺음이 빠지면 빈칸으로 넣고, 뒤에 붙인 "끝." 은 뗀다', () => {
    expect(withSubmissionTail(ANSWER)).toMatch(/기각되어야 합니다\.\n\n\d{4}\. ○\. ○\.\n\n피청구인 ○○\n\n○○행정심판위원회 귀중$/);
    expect(withSubmissionTail(`${ANSWER}${TAIL}  끝.`)).toBe(`${ANSWER}${TAIL}`);
  });

  it('한글 문서에서 날짜는 가운데, 피청구인은 오른쪽이고 끝 표시가 없다', async () => {
    const out = join(dir, '답변서.hwpx');
    // 초안이 돌려주는 글은 날짜 줄이 "2026\\. ○. ○." 이다 (번호 목록으로 읽히지 않게)
    reply = () => `${ANSWER}${TAIL}`;
    const { markdown } = await draftDocument({ instruction: '기각을 구함', kind: 'appeal', references: [claim] }, signal());
    expect(markdown).toContain('\n2026\\. ○. ○.\n');
    const r = await generateHwpx({ markdown, preset: 'notice', end_mark: true, output_path: out });
    const { readFileSync } = await import('node:fs');
    const buf = readFileSync(r.output_path!);
    const zip = await JSZip.loadAsync(buf);
    const [sec, head] = await Promise.all(['Contents/section0.xml', 'Contents/header.xml'].map((n) => zip.file(n)!.async('string')));
    const alignOf = (text: string) => {
      const p = sec.split('<hp:p ').find((x) => x.replace(/<[^>]+>/g, '').includes(text))!;
      const id = /paraPrIDRef="(\d+)"/.exec(p)![1];
      return /<hh:align horizontal="(\w+)"/.exec(head.slice(head.indexOf(`<hh:paraPr id="${id}"`)))![1];
    };
    expect(alignOf('2026. ○. ○.')).toBe('CENTER');
    expect(alignOf('피청구인 가온시장')).toBe('RIGHT');
    const md = await parse(buf);
    expect(md.success && md.markdown).toContain('가온도행정심판위원회 귀중');
    expect(md.success && md.markdown).not.toMatch(/끝\./);
    expect(md.success && md.markdown).toMatch(/근거: 식품위생법/);
  });

  it('귀중으로 끝나지 않는 통지문은 손대지 않는다', () => {
    expect(submissionTail('# 안내\n\n1. 알립니다.')).toBeNull();
    expect(submissionTail('# 안내\n\n| 받는 곳 | 위원회 귀중')).toBeNull();
  });
});

it('쪽 수를 줄일 때 불복 안내와 답변서 끝맺음은 고를 수 없다', () => {
  const pick = (md: string) => { const l = md.split('\n'); return trimmable(l).map((i) => l[i].trim()); };
  expect(pick(`# 제목\n\n1. 알립니다.\n2. ${APPEAL_RIGHTS}\n  가. 대상이 되는 처분: 영업정지`)).toEqual(['1. 알립니다.']);
  expect(pick(`# 답변서\n\n1. 결론${TAIL}`)).toEqual(['1. 결론']);
  expect(pick(`# 답변서\n\n1. 결론${TAIL.replace('2026.', '2026\\.')}`)).toEqual(['1. 결론']);
});

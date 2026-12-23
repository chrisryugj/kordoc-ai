/** 97차 3회: 받은 공문 기한 (실제 공문 270건을 읽어 본 것)
 *  쉼표로 끝나 다음 항목으로 이어지는 배경 문장("…12월 31일까지 귀국해야 하며 … 알려온 바,")이 기한 달린 요청이 됐다:
 *  받는 기관이 할 일(게시·안내)에는 기한이 없는데 접수함에는 12. 31. 기한의 할 일로 보였다 */
import { describe, expect, it } from 'vitest';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r97c-clause-');
const { extractInbox } = await import('../src/core/inbox/extract.js');

const letter = (body: string, sent = '2026. 8. 27.') => `가온청\n\n수신 수신자 참조\n\n(경유)\n\n제목 허가 신청 안내 협조 요청\n\n${body}\n\n가온청장\n\n시행 제도과-6562 (${sent}) 접수\n`;

describe('H1 다음 항목으로 이어지는 배경 문장은 요청이 아니다', () => {
  const body = [
    '1. 가온병무청 자원관리과-3052호(2026. 8. 20.) 허가 신청 안내 협조 요청과 관련입니다.',
    '2. 가온병무청은 붙임 공문을 통해 올해 24세인 사람은 2026년 12월 31일까지 귀국해야 하며, 계속 체재하려면 2027년 1월 15일까지 허가를 받아야 함을 알려온 바,',
    '3. 각 기관에서는 정해진 기간 내 허가 신청을 하지 않아 제재를 받는 사례가 발생하고 있어 아래와 같이 요청드리니, 적극 협조하여 주시기 바랍니다.',
    '가. 안내문(붙임) 게시: 각 기관 누리집 등',
    '나. 개별 안내: 기관별 관할 등록자',
    '붙임 안내문 1부.  끝.',
  ].join('\n\n');

  it('배경 문장의 날짜가 기한이 되지 않는다', () => {
    const r = extractInbox(letter(body), '2026-08-28');
    expect(r.requests.map((q) => q.due)).toEqual([undefined]);
    expect(r.requests[0].text).toContain('협조');
  });

  it('쉼표 없이 끝난 개조식 줄은 그대로 기한이다', () => {
    const r = extractInbox(letter('1. 아래와 같이 안내합니다.\n\n가. 참석자 명단을 9. 4.(금)까지 공문 회신\n\n끝.'), '2026-08-28');
    expect(r.requests).toEqual([{ text: '참석자 명단을 공문 회신', due: '2026-09-04' }]);
  });
});

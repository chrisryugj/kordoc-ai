/** 97차 3회: 받은 공문 기한 (실제 공문 270건을 읽어 본 것)
 *  글상자(한 칸짜리 표) 안에 적은 "○ … 제출: 2026. 4. 27.(월)까지" 줄을 읽지 않아, 기한 셋이 적힌 공문이 기한 없음으로 들어갔다 */
import { describe, expect, it } from 'vitest';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r97c-box-');
const { extractInbox } = await import('../src/core/inbox/extract.js');

const letter = (body: string, sent = '2026. 8. 27.') => `가온청\n\n수신 수신자 참조\n\n(경유)\n\n제목 허가 신청 안내 협조 요청\n\n${body}\n\n가온청장\n\n시행 제도과-6562 (${sent}) 접수\n`;

describe('H2 글상자(표 칸) 안의 기한 줄', () => {
  const box = [
    '<table>',
    '<tr><th></th><th rowspan="2">행정 사항</th></tr>',
    '<tr><td></td></tr>',
    '<tr><td colspan="2">○ 상호 부존재 자치법규 부서의견 제출: <u>2026. 4. 27.(월)까지</u>[붙임 3]<br>○ 통합 입법안 제출(3건): <u>2026. 5. 6.(수)까지</u>[붙임 4]<br>- 특수교육(통합), 건강(통합)<br>○ 위임 자치법규 입법안 제출(3건): <u>2026. 5. 8.(금) 18:00까지</u>[붙임 4]<br>- 영재학교, 외국교육기관</td></tr>',
    '</table>',
  ].join('\n');
  const body = `2. 회의 결과에 따라 제출 대상을 추가 확정하였으니, 다음 일정에 따라 입법안과 처리 의견을 제출하여 주시기 바랍니다.\n\n${box}\n\n붙임 제출 대상 목록 1부.  끝.`;

  it('칸 안 줄마다 기한을 읽는다', () => {
    const r = extractInbox(letter(body, '2026. 4. 23.'), '2026-04-23');
    expect(r.requests.filter((q) => q.due).map((q) => [q.due, q.due_time])).toEqual([
      ['2026-04-27', undefined], ['2026-05-06', undefined], ['2026-05-08', '18:00'],
    ]);
    expect(r.requests[0].text).toContain('부서의견 제출');
    expect(r.requests[1].text).not.toContain('특수교육');
  });

  it('마크다운 표의 한 칸 글상자도 읽는다', () => {
    const md = letter('1. 아래 일정에 따라 자료를 제출하여 주시기 바랍니다.\n\n| ○ 수요조사서 제출: 9. 4.(금)까지<br>○ 결과보고서 제출: 9. 18.(금)까지 |\n| --- |\n\n끝.');
    expect(extractInbox(md, '2026-08-28').requests.filter((q) => q.due).map((q) => q.due)).toEqual(['2026-09-04', '2026-09-18']);
  });

  it('요청하는 말이 없는 일정표 칸은 기한이 아니다', () => {
    const md = letter('1. 행사를 아래와 같이 개최하오니 참석하여 주시기 바랍니다.\n\n| 구분 | 일정 |\n| --- | --- |\n| 전시 | 9. 1.(화)부터 9. 30.(수)까지 운영 |\n| 접수대 | 9. 4.(금) 18:00까지 운영 |\n\n끝.');
    expect(extractInbox(md, '2026-08-28').requests).toEqual([{ text: '행사 참석' }]);
  });

  it('머리 칸이 제출기한인 표는 종전대로 한 번만 읽는다', () => {
    const md = letter('1. 관련 자료를 제출하여 주시기 바랍니다.\n\n| 구분 | 제출 서류 | 제출기한 |\n| --- | --- | --- |\n| 1차 | 신청서 | 9. 4.(금)까지 제출 |\n\n끝.');
    expect(extractInbox(md, '2026-08-28').requests).toEqual([{ text: '관련 자료를 제출', due: '2026-09-04' }]);
  });
});

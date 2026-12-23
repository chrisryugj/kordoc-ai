/** 시행일이 없는 온나라 공문 — 온나라 PDF·HWP 대부분은 시행 줄에 날짜가 없고("시행 정책기획관-12281 접수") 날짜는 결재선 줄에 있다
 *  ("… 정책기획관 전결 2026. 10. 7."). 시행일이 비어 연도 없는 기한("1. 5.까지")을 넣은 날 기준으로 짐작했고, 한 해 지난 공문을
 *  늦게 넣으면 다음 해로 잡혔다. 결재선의 마지막 결재 날짜를 시행일로 쓴다 (r97 5회차, 실제 공문 390건에서 시행일을 찾은 비율로 전후 비교) */
import { describe, expect, it } from 'vitest';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r97e-inbox-');
const { extractInbox } = await import('../src/core/inbox/extract.js');

const BODY = '가온부\n\n수신 수신자 참조\n\n(경유)\n\n제목 자료 제출 요청\n\n1. 참석자 명단을 1. 5.까지 제출하여 주시기 바랍니다.\n\n붙임 서식 1부. 끝.\n\n가온부장관\n\n수신자 가온시장, 나래시장\n\n';
const FOOT = '\n\n협조자\n\n시행 정책기획관-12281 접수\n\n우 30109 가온시 한빛로 123 / http://www.gaon.example\n';
const letter = (approval: string) => `${BODY}${approval}${FOOT}`;

describe('시행 줄에 날짜가 없으면 결재선의 결재 날짜를 시행일로', () => {
  it.each([
    ['주무관 사무관 정책기획관 전결 2026. 12. 21.\n\n이유미 양민영 정연웅', '2026-12-21'],
    ['주무관 사무관 정책기획관\n\n이유미 양민영 정연웅\n\n기획조정실장 2026. 12. 21.\n\n강상욱', '2026-12-21'],
    ['경감 경정 대결 2026. 12. 21. 청장 전결\n\n김명진 안권식', '2026-12-21'],
    ['| 주무관 | 사무관 | 정책기획관 전결 2026.12.21. |\n| --- | --- | --- |\n| 이유미 | 양민영 | 정연웅 |', '2026-12-21'],
  ])('%s', (approval, sent) => {
    // 한 해 지난 공문을 늦게 넣어도(넣은 날 2027-11-30) 기한은 시행일 기준이다
    const late = extractInbox(letter(approval), '2027-11-30');
    expect(late.sent_date).toBe(sent);
    expect(late.requests.map((q) => q.due)).toEqual(['2027-01-05']);
    expect(late.doc_number).toContain('정책기획관-12281');
  });

  it('시행 줄에 날짜가 있으면 그 날짜가 먼저다', () => {
    const text = letter('주무관 정책기획관 전결 2026. 12. 21.').replace('시행 정책기획관-12281 접수', '시행 정책기획관-12281 (2026. 12. 22.) 접수');
    expect(extractInbox(text, '2027-11-30').sent_date).toBe('2026-12-22');
  });

  it('결재선이 아닌 줄의 날짜는 쓰지 않는다 (확신이 없으면 비운다)', () => {
    // 본문 끝 줄의 날짜, 연도 없는 결재 날짜(옛 서식 "12/21"), 결재선 없는 글
    for (const approval of ['', '주무관 사무관 정책기획관 12/21 전결\n\n이유미 양민영 정연웅']) {
      const r = extractInbox(letter(approval), '2027-11-30');
      expect(r.sent_date, approval).toBeUndefined();
      // 넣은 날 기준으로 짐작한다 (화면이 그렇게 알린다)
      expect(r.requests.map((q) => q.due), approval).toEqual(['2028-01-05']);
    }
    const body = letter('').replace('붙임 서식 1부. 끝.', '붙임 2026. 12. 21. 회의 자료 1부.');
    expect(extractInbox(body, '2027-11-30').sent_date).toBeUndefined();
  });
});

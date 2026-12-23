/** 97차 4회: 받은 공문 기한 (3회차 고침을 다시 본 것, 실제 공문 390건으로 전후 비교)
 *  H1 쉼표로 끝난 줄을 모두 배경 문장으로 보아, 항목 끝에 쉼표를 찍은 개조식 요청("가. 12. 18.(금)까지 명단 제출,")의 기한이 빠졌다 */
import { describe, expect, it } from 'vitest';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r97d-inbox-');
const { extractInbox } = await import('../src/core/inbox/extract.js');

const letter = (body: string, sent = '2026. 12. 1.') => `가온시\n\n수신 수신자 참조\n\n(경유)\n\n제목 자료 제출 요청\n\n${body}\n\n가온시장\n\n시행 총무과-123 (${sent}) 접수\n`;
const dues = (body: string) => extractInbox(letter(body), '2026-12-01').requests.map((q) => [q.due, q.text]);

describe('H1 쉼표로 끝난 개조식 요청', () => {
  it('요청하는 말로 끝난 줄은 쉼표가 있어도 기한이다', () => {
    expect(dues('1. 아래 사항을 알려드립니다.\n\n- 12. 18.(금)까지 참석자 명단 제출,\n\n- 12. 24.(목)까지 발표 자료 제출\n\n끝.')).toEqual([
      ['2026-12-18', '참석자 명단 제출'], ['2026-12-24', '발표 자료 제출'],
    ]);
    expect(dues('1. 아래와 같이 요청합니다.\n\n가. 실적을 12. 18.(금)까지 제출하고,\n\n나. 담당자 명단을 12. 24.(목)까지 제출하여 주시기 바랍니다.\n\n끝.').map((d) => d[0])).toEqual(['2026-12-18', '2026-12-24']);
  });

  it('다음 항목으로 이어지는 배경 문장은 종전대로 기한이 아니다', () => {
    const body = '2. 가온청은 올해 24세인 사람은 2026년 12월 31일까지 귀국해야 하며, 계속 체재하려면 2027년 1월 15일까지 허가 신청을 해야 함을 알려온 바,\n\n3. 각 기관에서는 적극 협조하여 주시기 바랍니다.\n\n끝.';
    expect(dues(body).map((d) => d[0])).toEqual([undefined]);
  });
});

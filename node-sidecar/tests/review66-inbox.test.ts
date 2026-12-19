/** 66차: 받은 공문 기한
 *  H1 날짜와 "까지" 사이에 시각 범위·덧말이 있으면 기한이 통째로 빠졌다(09:00~18:00까지 · 오전 9시부터 오후 6시까지 · 18:00시까지 · 18:00 이전까지 · 자정까지)
 *  H2 시행일을 못 읽은 공문의 지난 날짜를 다음 해로 올리며 요일을 버렸고(10. 16.(금) → 다음 해 토요일), 다른 날 다시 넣으면 그날 기준으로 기한이 바뀌었다
 *  M  표의 기한 칸이 기간이면 시작일, 물결로 시작하면 기한 없음 · L "5시 30분까지" 가 05:30 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r66-inbox-');
const { extractInbox } = await import('../src/core/inbox/extract.js');
const { inboxAdd, inboxUpdate } = await import('../src/core/inbox/index.js');

const letter = (body: string, sent = '2026. 12. 10.') => `가온시\n\n수신 각 부서장\n제목 자료 제출 요청\n\n1. ${body}\n\n시행 총무과-1234 (${sent})\n`;
const due = (body: string, sent?: string, today = '2026-12-10') => extractInbox(letter(body, sent), today).requests.map((r) => [r.due, r.due_time]);

afterEach(() => { vi.useRealTimers(); });

describe('기한 시각', () => {
  it.each([
    ['신청서는 12. 14.(월)~12. 18.(금) 09:00~18:00까지 방문 접수하여 주시기 바랍니다.', '18:00'],
    ['신청서를 12. 18.(금) 오전 9시부터 오후 6시까지 제출하여 주시기 바랍니다.', '18:00'],
    ['신청서를 12. 18.(금) 18:00시까지 제출하여 주시기 바랍니다.', '18:00'],
    ['신청서를 12. 18.(금) 18:00 이전까지 제출하여 주시기 바랍니다.', '18:00'],
    ['신청서를 12. 18.(금) 자정까지 제출하여 주시기 바랍니다.', '24:00'],
    ['신청서를 12. 18.(금) 정오까지 제출하여 주시기 바랍니다.', '12:00'],
    ['신청서를 12. 18.(금) 5시 30분까지 제출하여 주시기 바랍니다.', '17:30'],
  ])('%s', (body, time) => {
    expect(due(body)).toEqual([['2026-12-18', time]]);
  });
});

describe('해 넘김', () => {
  it('시행일 없는 공문의 지난 날짜는 요일이 맞는 올해로', () => {
    const r = extractInbox('제목 실적 제출\n\n실적을 10. 16.(금)까지 제출하여 주시기 바랍니다.\n', '2026-12-20');
    expect(r.requests[0]?.due).toBe('2026-10-16');
  });

  it('다른 날 다시 넣어도 처음 넣은 날 기준으로 뽑아 기한이 그대로', async () => {
    const file = join(tempDir('kordoc-r66-letter-'), '공문.txt');
    writeFileSync(file, '제목 실적 제출\n\n실적을 1. 8.(금)까지 제출하여 주시기 바랍니다.\n');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 20, 10));
    const a = await inboxAdd([file]);
    expect(a.items[0].due).toBe('2027-01-08');
    await inboxUpdate({ id: a.items[0].id, note: '1월 초 제출 예정' });
    vi.setSystemTime(new Date(2027, 2, 15, 10));
    const b = await inboxAdd([file]);
    expect(b.added).toBe(0);
    expect(b.items[0].due).toBe('2027-01-08');
    expect(b.items[0].note).toBe('1월 초 제출 예정');
  });
});

describe('표의 기한 칸', () => {
  it.each([
    ['| 구분 | 제출기한 |\n| --- | --- |\n| 실적 자료 | 12. 14.(월) ~ 12. 18.(금) |'],
    ['| 구분 | 제출기한 |\n| --- | --- |\n| 실적 자료 | ~12. 18.(금) |'],
  ])('기간이면 끝 날짜, 물결로 시작하면 물결 뒤 날짜', (table) => {
    const r = extractInbox(`가온시\n\n제목 실적 자료 제출\n\n1. 아래 자료를 제출하여 주시기 바랍니다.\n\n${table}\n\n시행 총무과-1234 (2026. 12. 10.)\n`, '2026-12-10');
    expect(r.requests.map((q) => q.due)).toContain('2026-12-18');
    expect(r.requests.map((q) => q.due)).not.toContain('2026-12-14');
  });
});

/** 42차 리뷰: 받은 공문·영수증으로 지출조서
 *  붙임 공문이 섞인 합본 · 지난 날짜 칸 · 접두어 붙은 기한 칸 · 칸 속 표 · 기관 이름 겹침 · 잠금 · 천원 단위 · 한 줄 공급가액 · 외화 · 카드 · 빈 파일 */

import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { extractInbox } from '../src/core/inbox/extract.js';
import { maskCardLines, parseReceipt, type ReceiptLine } from '../src/core/receipt/parse.js';
import { call, setupEnv } from './doc-helpers.js';

const TODAY = '2026-12-09';
const letter = (body: string, sent = '2026. 12. 5.', agency = '가온도', sihaeng = '총무과-100') =>
  [agency, '수신 가온시장(행정지원과장)', '(경유)', '제목 시험 공문', body, `${agency}지사`, `시행 ${sihaeng} (${sent}) 접수 ( )`].join('\n\n');

describe('42차: 받은 공문 읽기', () => {
  it('합본의 붙임 공문(윗기관 원 공문)을 앞 공문과 섞지 않는다', () => {
    const fwd = ['가온시', '수신 가온시 각 동장', '(경유)', '제목 2027년 사업 수요 조사 알림', '1. 관련: 가온도 총무과-100(2026. 11. 20.)',
      '2. 위 호와 관련하여 붙임 수요 조사서를 작성하여 2026. 12. 15.(화)까지 제출하여 주시기 바랍니다.', '붙임 가온도 공문 1부. 끝.', '가온시장',
      '시행 행정지원과-300 (2026. 12. 3.) 접수 ( )'].join('\n\n');
    const orig = letter('1. 붙임 서식을 작성하여 2026. 12. 1.(화)까지 제출하여 주시기 바랍니다.', '2026. 11. 20.');
    const r = extractInbox(`${fwd}\n\n${orig}`, TODAY);
    expect(r).toMatchObject({ doc_number: '가온시 행정지원과-300', sent_date: '2026-12-03' });
    expect(r.requests.map((q) => q.due)).toEqual(['2026-12-15']);
    // 붙임이 내부결재 문서여도 앞 공문의 요청을 버리지 않는다
    const internal = ['가온시', '수신 내부결재', '제목 계획', '내부 계획입니다. 끝.', '시행 기획과-9 (2026. 11. 1.)'].join('\n\n');
    expect(extractInbox(`${fwd}\n\n${internal}`, TODAY).requests).toHaveLength(1);
  });

  it('시행일보다 앞선 표 칸 날짜(접수일자·신청일)는 기한이 아니다', () => {
    const r = extractInbox(['가온도', '수신 홍길동 귀하', '제목 정보공개 결정 통지서', '| 접수일자 | 2026. 11. 28.(토) | 접수번호 | 3819383 |',
      '귀하의 정보공개 청구에 대한 결정내용을 위와 같이 통지합니다. 끝.', '가온도지사', '시행 총무과-100 (2026. 12. 5.) 접수 ( )'].join('\n\n'), TODAY);
    expect(r.requests).toEqual([]);
    const s = extractInbox(letter('1. 사용허가를 아래와 같이 승인하오니 사용료를 납부하여 주시기 바랍니다.\n\n| 신청일 | 2026. 11. 20. |'), TODAY);
    expect(s.requests.every((q) => !q.due)).toBe(true);
  });

  it('"의견제출기한"·"자료제출 기한" 처럼 앞말이 붙은 기한 칸도 읽는다', () => {
    expect(extractInbox(letter('처분의 내용을 통지하오니 의견을 제출하여 주시기 바랍니다.\n\n| 의견제출기한 | 2026. 12. 21.(월) |'), TODAY).requests[0].due).toBe('2026-12-21');
    expect(extractInbox(letter('1. 실적을 작성하여 제출하여 주시기 바랍니다.\n\n| 구분 | 내용 |\n| 자료제출 기한 | 2026. 12. 18.(금) |'), TODAY).requests[0].due).toBe('2026-12-18');
  });

  it('칸 속 표가 있는 표에서 태그가 새지 않고 바깥 표의 기한을 읽는다', () => {
    const r = extractInbox(letter(['1. 참가 신청서를 제출하여 주시기 바랍니다.',
      '<table><tr><td>일정</td><td><table><tr><td>1차</td><td>12. 15.</td></tr></table></td></tr><tr><td>제출기한</td><td>2026. 12. 18.(금)</td></tr></table>'].join('\n\n')), TODAY);
    expect(JSON.stringify(r)).not.toMatch(/<t[rd]>/);
    expect(r.requests[0].due).toBe('2026-12-18');
  });

  it('문서번호가 기관 이름으로 시작하면 기관 이름을 또 붙이지 않는다', () => {
    expect(extractInbox(letter('1. 결과를 12. 15.까지 제출하여 주시기 바랍니다.', '2026. 12. 5.', '가온구긴급구조통제단', '가온구긴급구조통제단-613'), TODAY).doc_number).toBe('가온구긴급구조통제단-613');
  });

  it('죽은 잠금을 두 엔진이 같이 치워도 두 엔진의 고친 것이 다 남는다', async () => {
    const env = setupEnv();
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const MOD = '../src/core/inbox/index.js';
    // Windows에서 잠금 파일 삭제가 잠시 거절돼도 다음 엔진이 10초 동안 기다리면 안 된다.
    const file = join(env.data, 'inbox.json');
    const realFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let denied = false;
    const unlink: typeof realFs.unlink = async (p) => {
      if (!denied && p === file + '.lock' && readFileSync(p, 'utf-8') !== '99999') {
        denied = true;
        throw Object.assign(new Error('busy'), { code: 'EPERM' });
      }
      return realFs.unlink(p);
    };
    vi.resetModules();
    vi.doMock('node:fs/promises', async () => {
      const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      return { ...real, default: real, unlink, writeFile: async (p: never, ...a: never[]) => { if (String(p).endsWith('.tmp')) await sleep(30); return (real.writeFile as (...x: unknown[]) => Promise<void>)(p, ...a); } };
    });
    const A = await import(MOD);
    vi.resetModules();
    vi.doMock('node:fs/promises', async () => {
      const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      return { ...real, default: real, unlink, stat: async (p: never) => { const s = await real.stat(p); await sleep(5); return s; } };
    });
    const B = await import(MOD);
    vi.doUnmock('node:fs/promises');
    vi.resetModules();
    const item = (id: string) => ({ id, path: `/x/${id}.hwpx`, name: `${id}.hwpx`, added_at: '2026-12-01T00:00:00.000Z', requests: [], status: 'todo' });
    writeFileSync(file, JSON.stringify({ version: 1, items: [item('a'), item('b')] }));
    writeFileSync(`${file}.lock`, '99999');
    const old = new Date(Date.now() - 20_000);
    utimesSync(`${file}.lock`, old, old);
    await Promise.all([A.inboxUpdate({ id: 'a', note: '메모A' }), B.inboxUpdate({ id: 'b', note: '메모B' })]);
    const items = JSON.parse(readFileSync(file, 'utf-8')).items;
    expect([items[0].note, items[1].note]).toEqual(['메모A', '메모B']);
    expect(denied).toBe(true);
    expect(existsSync(file + '.lock')).toBe(false);
  });
});

const L = (...rows: Array<string | string[]>): ReceiptLine[] => rows.map((r) => (Array.isArray(r) ? { text: r.join(' '), cells: r, confidence: 1 } : { text: r, cells: [r], confidence: 1 }));
const fields = (lines: ReceiptLine[]) => parseReceipt(lines).fields;

describe('42차: 영수증 읽기', () => {
  it('한 줄에 나란한 "공급가액 41,000 부가세 4,100" 에서 공급가액은 앞 금액', () => {
    expect(fields(L('가온문구', '2026-11-04 13:22', ['공급가액 41,000', '부가세 4,100'], '합계 45,100')).supply?.value).toBe('41000');
    expect(fields(L('가온문구', '2026-11-04 13:22', '과세물품가액 10,000 부가세 1,000', '합계 11,000')).supply?.value).toBe('10000');
  });
  it('외화·소수 합계는 사람이 보게 노랗게 (0.8 아래)', () => {
    expect(fields(L('GAON HOTEL TOKYO', '2026-11-04 13:22', ['합계', 'USD 1,234.56'])).total?.confidence).toBeLessThan(0.8);
  });
  it('가린 카드 숫자("VISA ****1234")를 합계로 집지 않는다', () => {
    expect(fields(L('GAON CAFE', '2026-11-04 13:22', 'VISA ****1234')).total).toBeUndefined();
  });
  it('15자리 카드번호(4-6-5)도 가린다', () => {
    expect(maskCardLines(L('카드번호 3712-345678-91234'))[0].text).not.toContain('345678');
  });
});

describe('42차: 지출조서 천원 단위·저장 실패', () => {
  const rows = [
    { date: '2026-11-01', vendor: '가온25', brn: '', purpose: '사무용품', amount: '51700', payment: '카드' },
    { date: '2026-11-02', vendor: '가온문구', brn: '', purpose: '복사지', amount: '45100', payment: '카드' },
  ];
  const form = async (dir: string, name: string, md: string) => { const p = join(dir, name); writeFileSync(p, Buffer.from(await markdownToHwpx(md))); return p; };

  it('윗칸이 "금액(단위: 천원)" 인 두 줄 머리 아래 칸도 천원으로 나눈다', async () => {
    const env = setupEnv();
    const two = await form(env.work, '천원_두줄.hwpx', '# 지출조서\n\n<table><tr><th rowspan="2">연번</th><th rowspan="2">일자</th><th rowspan="2">거래처</th><th colspan="2">금액(단위: 천원)</th></tr><tr><th>부가세</th><th>합계금액</th></tr><tr><td>1</td><td></td><td></td><td></td><td></td></tr><tr><td>2</td><td></td><td></td><td></td><td></td></tr><tr><td>합계</td><td></td><td></td><td></td><td></td></tr></table>\n');
    await call('receipt_template_learn', { path: two, save: true });
    try {
      const r = await call('receipt_report', { rows, output_dir: env.out });
      expect(r.tsv).toContain('51.7');
      expect(r.tsv).not.toContain('51,700');
    } finally {
      await call('receipt_template_clear');
    }
  }, 60_000);

  it('표 밖 "지급총액(천원)" 칸도 천원으로', async () => {
    const env = setupEnv();
    const f = await form(env.work, '천원_지급조서.hwpx', '# 지급조서\n\n| 지급총액(천원) |  |\n| --- | --- |\n| 부서 |  |\n\n| 연번 | 지급일 | 지급처 | 내역 | 지급액(천원) |\n| --- | --- | --- | --- | --- |\n|  |  |  |  |  |\n|  |  |  |  |  |\n| 합계 |  |  |  |  |\n');
    const r = await call('receipt_report', { rows, form_path: f, output_dir: env.out });
    const md = (await parse(readFileSync(r.output_path))).markdown;
    expect(md).toMatch(/지급총액\(천원\) \| 96\.8 \|/);
    expect(r.warnings.join(' ')).toMatch(/지급총액\(천원\) 칸은 천원 단위/);
  }, 60_000);
});

/** 47차 리뷰 재현: 결재 전 점검 (지금 코드에서 실패해야 하는 시험만. 문서는 가상의 가온시 합성)
 *  실행: cd node-sidecar && node node_modules/vitest/vitest.mjs run --config <r47>/vitest.config.mjs r47-precheck */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { r47Env, SRC } from './review47-env';
import { endMarkFindings, placeholderFindings, sumFindings, weekdayFindings } from '../src/core/gongmun/consistency.js';
import { findPage } from '../src/core/gongmun/pages.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<any>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const table = (rows: string[][]) => [`| ${rows[0].join(' | ')} |`, `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map((r) => `| ${r.join(' | ')} |`)].join('\n');

describe('47차 표 합계', () => {
  it('R47-P1 단위가 다른 칸(만원과 억원, m와 km)은 단위를 맞춰 더한다: 맞는 합계를 "10,000억원"이라 하지 않는다', () => {
    const won = sumFindings([], table([['구분', '금액'], ['가 사업', '5,000만원'], ['나 사업', '5,000만원'], ['계', '1억원']]));
    const len = sumFindings([], table([['구분', '길이'], ['가 구간', '500m'], ['나 구간', '1.5km'], ['합계', '2km']]));
    expect(won).toEqual([]);
    expect(len).toEqual([]);
  });

  it('R47-P2 누계 열은 더하지 않는다 (월별 실적 표의 누계 칸을 합계 틀림으로 짚지 않는다)', () => {
    const f = sumFindings([], table([['월', '실적', '누계'], ['1월', '10', '10'], ['2월', '20', '30'], ['3월', '30', '60'], ['계', '60', '60']]));
    expect(f).toEqual([]);
  });

  it('R47-P3 계 열이 세부 열 앞에 있는 표(구분 | 계 | 남 | 여)도 틀린 합계를 짚는다', () => {
    const f = sumFindings([], table([['구분', '계', '남', '여'], ['가동', '10', '4', '5'], ['나동', '8', '3', '5']]));
    // 가동: 4 + 5 = 9 인데 계 10
    expect(f.map((x) => x.excerpt)).toEqual(['10']);
  });

  it('R47-P4 합계 행의 두 열이 같은 값으로 틀리면 두 열 다 짚는다', () => {
    const f = sumFindings([], table([['구분', '남', '여'], ['가동', '4', '6'], ['나동', '5', '3'], ['합계', '10', '10']]));
    // 남: 4 + 5 = 9, 여: 6 + 3 = 9 → 둘 다 틀림
    expect(f).toHaveLength(2);
  });
});

describe('47차 날짜와 요일', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('R47-P5 kordoc 이 짚은 연도 붙은 날짜와 글자가 겹친다고 다른 자리의 연도 없는 날짜 지적을 버리지 않는다', async () => {
    const env = r47Env('p5');
    const md = ['# 가온시 설명회 개최 계획', '', '1. 설명회: 2026. 11. 15.(월) 14:00', '', '2. 결과 보고: 1. 15.(월)까지', ''].join('\n');
    // 엔진 검사만으로는 연도 없는 "1. 15.(월)"(2026-01-15 목, 2027-01-15 금)을 짚는다
    expect(weekdayFindings(md).map((f) => f.excerpt)).toContain('1. 15.(월)');
    const path = join(env.work, '설명회.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
    const { precheck } = await import(`${SRC}/core/gongmun/precheck.ts`);
    const r = await precheck({ path });
    const weekday = r.items.filter((x: { rule?: string }) => x.rule === 'WEEKDAY_MISMATCH').map((x: { excerpt?: string }) => x.excerpt);
    expect(weekday).toContain('2026. 11. 15.(월)');
    expect(weekday).toContain('1. 15.(월)');
  }, 60_000);

  it('R47-P6 결재 전(오늘 2026-12-09) 기안문의 1월 날짜는 맨 앞 관련 문서 날짜(3월)가 아니라 다음 해 요일로도 본다', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T10:00:00+09:00'));
    // 2027-01-12 은 화요일 (맞게 쓴 요일). 2026-01-12 는 월요일
    const f = weekdayFindings('1. 관련: 총무과-1234(2026. 3. 2.)\n2. 2027년 상반기 신규 직원 교육을 아래와 같이 실시하고자 합니다.\n  가. 일시: 1. 12.(화) 14:00');
    expect(f).toEqual([]);
  });
});

describe('47차 지적 발췌와 쪽', () => {
  it('R47-P7 병합 칸 표(HTML 표로 읽히는 표) 안 지적도 발췌에 HTML 태그가 없고 쪽을 단다', async () => {
    const env = r47Env('p7');
    const md = [
      '# 가온시 점검 회의',
      '',
      '2026.11.05. 회의 개최',
      '',
      '<table><tr><td rowspan="2">구분</td><td>일자</td></tr><tr><td>2026. 11. 15.(월) 회의</td></tr><tr><td>비고</td><td>2026.11.05. 개최</td></tr></table>',
      '',
    ].join('\n');
    const path = join(env.work, '병합표.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
    const { precheck } = await import(`${SRC}/core/gongmun/precheck.ts`);
    const r = await precheck({ path });
    const inTable = r.items.filter((x: { rule?: string; context?: string }) => x.rule === 'WEEKDAY_MISMATCH' || (x.rule === 'DATE_NO_SPACE' && /^2026\.11\.05\. 개최$|<t/.test(x.context ?? '')));
    expect(inTable.length).toBeGreaterThanOrEqual(2);
    for (const x of inTable) {
      expect(x.context).not.toMatch(/<\/?t[dhr]\b/);
      expect(x.page).toBe(1);
    }
  }, 60_000);

  it('R47-P7b 같은 문서의 "편집기에서 AI로 고치기" 요청 글에도 HTML 태그가 실리지 않는다', async () => {
    const env = r47Env('p7b');
    const md = ['# 가온시 점검 회의', '', '<table><tr><td rowspan="2">구분</td><td>일자</td></tr><tr><td>2026.11.6. 회의</td></tr><tr><td>비고</td><td>오후 2시 30분 개최</td></tr></table>', ''].join('\n');
    const path = join(env.work, '병합표2.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
    const { precheck } = await import(`${SRC}/core/gongmun/precheck.ts`);
    const { precheckTask, sentPoints } = await import('../../src/lib/hwp-agent/precheck-task');
    const r = await precheck({ path });
    expect(sentPoints(r.items).length).toBeGreaterThan(0);
    expect(precheckTask(r.items)).not.toMatch(/<\/?t[dhr]\b/);
  }, 60_000);

  it('R47-P8 쪽 찾기: 줄 이름과 값이 흩어져 든 앞 쪽("합계는 12,500천원")보다 그 표가 있는 쪽을 고른다', () => {
    const squash = (s: string) => s.replace(/[\s 　]+/g, '');
    const pages = [
      '사업 개요 총사업비 합계는 12,500천원이며 국비 5,000천원',
      '표 2 세부 내역 구분 국비 시비 계 가 사업 1,000 1,500 2,500 나 사업 500 1,000 1,500 합계 1,500 2,500 4,000',
    ].map(squash);
    // 표 합계 지적의 발췌는 "줄 이름 + 값" (consistency.ts 263행)
    expect(findPage(pages, '합계 2,500')).toBe(2);
  });
});

describe('47차 끝 표시·채우지 않은 자리', () => {
  it('R47-P9 "끝.."(마침표 하나 더)은 끝 표시가 없다고 하지 않는다 (있다면 그 자리를 짚는다)', () => {
    // 붙임 없이 본문 끝에 "끝.." (코퍼스 결재문서 1건과 같은 꼴: 지적이 자리 없이 "없습니다"로 나왔다)
    const text = ['수신 가온시장(총무과장)', '제목 상반기 소통활동 보고', '1. 상반기 직원 소통활동 결과를 아래와 같이 보고합니다.', '', '가. 대상: 의무기록실, 임상심리실. 끝..'].join('\n');
    const f = endMarkFindings(text);
    const missingWithoutPlace = f.filter((x) => /없습니다/.test(x.message) && !/끝\.\./.test(x.excerpt ?? ''));
    expect(missingWithoutPlace).toEqual([]);
  });

  it('R47-P10 옷 치수 "XXXL"은 채우지 않은 자리(XXX)가 아니다', () => {
    expect(placeholderFindings('2. 단체복 치수: XXXL 2벌, XXL 5벌')).toEqual([]);
  });
});

describe('47차 남은 개인정보', () => {
  it('R47-P11 설정의 기관 전자우편·주소(결문)는 검토 탭이 남길 것으로 넘겨 개인정보로 짚지 않는다', async () => {
    const env = r47Env('p11');
    const { keepFromSettings } = await import('../../src/components/workbench/tools/ReviewTool');
    const org = { phone: '031-000-0000', fax: '031-000-0001', person: '김가온', email: 'gaon@example.go.kr', address: '경기도 가온시 시청로 1' };
    const md = ['# 2026년 하반기 교육 계획 알림', '', '수신 수신자 참조', '', '1. 2026년 하반기 직원 교육 계획을 붙임과 같이 알려 드립니다.', '', '붙임  교육 계획 1부.  끝.', '', '가온시장', '',
      '시행 총무과-1234 (2026. 11. 20.) 접수', '', `우 12345 ${org.address} / www.gaon.example`, '', `전화 ${org.phone} 전송 ${org.fax} / ${org.email} / 공개`].join('\n');
    const path = join(env.work, '기안문.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
    const { precheck } = await import(`${SRC}/core/gongmun/precheck.ts`);
    const r = await precheck({ path, keep: keepFromSettings(org) });
    const privacy = r.items.filter((x: { rule?: string }) => x.rule === 'PRIVACY_EMAIL' || x.rule === 'PRIVACY_ADDRESS').map((x: { rule?: string }) => x.rule);
    expect(privacy).toEqual([]);
  }, 60_000);
});

describe('47차 편집기 AI 지적 목록 (precheck-task)', () => {
  it('R47-P12 띄어쓰기 고칠 값이 0 빼기까지 하는 날짜(2026.11.05.)는 AI 에 한 지적으로만 보낸다 (먼저 고치면 둘째 원문이 사라진다)', async () => {
    const { lintText } = await import(`${SRC}/core/gongmun/lint.ts`);
    const { sentPoints } = await import('../../src/lib/hwp-agent/precheck-task');
    const items = lintText('1. 일정: 2026.11.05. 정기 회의', { document: false });
    // 엔진은 0 빼기 지적의 고칠 값을 일부러 뺐다(띄어쓰기 고칠 값 "2026. 11. 5." 가 0 빼기까지 한다: lint.ts 276~282행)
    expect(items.find((f) => f.rule === 'DATE_NO_SPACE')?.fix?.to).toBe('2026. 11. 5.');
    const points = sentPoints(items);
    // 원문 "2026.11.05" 는 첫 지적을 고치면 문서에 없다 → AI 는 "찾지 못한 지적"으로 되돌려 보낸다
    const covered = points.filter((p) => !p.fix && points.some((q) => q !== p && q.fix && p.excerpt && q.fix.from.includes(p.excerpt)));
    expect(covered).toEqual([]);
  });
});

/** 번호 붙은 설문 문항 머리 칸 — 설문 결과 엑셀의 머리 줄 "문1: 만족도 | 문2: 건의사항" 은 모든 칸이 "이름: 값" 꼴이라 머리 줄 위의 정보 줄
 *  ("부서명: 총무과 | 작성자: 홍길동")로 보아 건너뛰고, 첫 응답 줄을 열 이름으로 읽었다. 문서 수합의 전부터의 규칙이고, 6회차에 명부 읽기가
 *  같은 머리 줄 찾기(excel headerRow)를 쓰면서 명부에서 가져오기·명부 여러 장 만들기에도 생겼다 (r97 8회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';
import { buildXlsx } from '../src/core/excel/xlsx.js';
import { headerRow } from '../src/core/excel/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe('번호 붙은 설문 문항 칸은 머리 줄이다', () => {
  const heads: string[][] = [
    ['문1: 만족도', '문2: 건의사항'],
    ['문1: 만족도', '문2: 재참여 의향', '문3: 건의사항'],
    ['Q1: 만족도', 'Q2: 건의사항'],
    ['문항 1: 교육 내용', '문항 2: 강사', '문항 3: 시설'],
    ['설문1: 만족도', '설문2: 건의사항'],
    ['질문1：만족도', '질문2：건의사항'],
  ];
  it.each(heads)('%s | %s', (...head) => {
    const h = head.filter((c) => typeof c === 'string') as string[];
    expect(headerRow([h, h.map(() => '매우 만족'), h.map(() => '보통')])).toBe(0);
    expect(headerRow([['교육 만족도 조사 결과'], h, h.map(() => '매우 만족'), h.map(() => '보통')])).toBe(1);
    // 위에 정보 줄이 있으면 그 줄만 건너뛴다
    expect(headerRow([['부서명: 총무과', '작성자: 홍길동'], h, h.map(() => '매우 만족')])).toBe(1);
  });

  it('정보 줄은 전처럼 건너뛴다', () => {
    const HEAD = ['연번', '성명', '부서'];
    // 번호가 붙은 정보 줄도: 번호만 보고 머리 줄로 읽은 첫 고침은 독립 검증에서 아래 줄들이 열 이름이 됐다
    for (const info of [['부서명: 총무과', '작성자: 홍길동'], ['1) 부서명: 총무과', '2) 작성자: 홍길동'], ['작성 부서: 총무과', '작성자: 홍길동', '작성일: 2026. 12. 1.'], ['담당1: 홍길동', '연락처: 450-7114'], ['1팀: 김가온', '2팀: 이나래'],
      ['담당1: 홍길동', '담당2: 김가온'], ['붙임1: 참석자 명단', '붙임2: 일정표'], ['연락처1: 02-450-7114', '연락처2: 010-1234-5678'], ['문의1: 450-7114', '문의2: 450-7115'], ['작성자1: 홍길동', '작성자2: 김가온'],
      ['회의실 1: 대회의실', '회의실 2: 소회의실'], ['1: 총무과', '2: 세무과'], ['교육 1: 14:00', '교육 2: 16:00'], ['시간: 14:00', '시간: 16:00']]) {
      expect(headerRow([info, HEAD, ['1', '김가온', '총무과']]), info.join(' | ')).toBe(1);
    }
  });

  it('명부에서 가져오기와 문서 수합이 설문 결과의 머리 줄을 읽는다', async () => {
    const d = join(env.work, 'h97h-survey'); mkdirSync(d, { recursive: true });
    const HEAD = ['문1: 만족도', '문2: 건의사항'];
    const x = join(d, '설문결과.xlsx');
    writeFileSync(x, await buildXlsx([{ name: '결과', rows: [HEAD, ['매우 만족', '없음'], ['보통', '주차 공간 부족']] }]));
    const r = await call('roster_read', { path: x });
    expect(r.header).toEqual(HEAD);
    expect(r.rows).toHaveLength(2);
    const paths: string[] = [];
    for (const [dept, a, b] of [['총무과', '매우 만족', '없음'], ['세무과', '보통', '주차 공간 부족']]) {
      const p = join(d, `설문_${dept}.xlsx`);
      writeFileSync(p, await buildXlsx([{ name: '결과', rows: [['부서', ...HEAD], [dept, a, b]] }]));
      paths.push(p);
    }
    const g = await call('collect_gather', { paths, roster: ['총무과', '세무과'] });
    expect(g.columns.map((c: { label: string }) => c.label)).toEqual(expect.arrayContaining(HEAD));
  }, 60_000);
});

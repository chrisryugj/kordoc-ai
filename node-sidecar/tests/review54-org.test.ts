/** 54차 리뷰: 내 기관 정보
 *  ORG-LINE 결재선(설정 안내: "결재란에 왼쪽부터")에 결재란 첫 칸 "담당"을 넣으면 기안문 결문이 기안자를 앞에 또 붙여
 *    "주무관 김가온 · 담당 · 팀장 · 과장"이 되고, 서식의 검토자 칸에도 "담당 팀장"이 들어갔다.
 *    첫 항목이 기안자 자리 이름일 때만 그 칸을 기안자 자리로 보고, 결재자만 적은 "팀장, 과장"은 그대로 둔다.
 *  ORG-HEAD 발신명의 직함: 지방의회는 "…의회의장", 동 행정복지센터·주민센터는 "…동장"인데 "…의회장"·"…행정복지센터장"으로 만들었다 */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'kordoc';
import { ORG, call, setupEnv } from './doc-helpers.js';
import { updateSettings } from '../src/infra/config.js';
import { headTitle, orgAutofill, orgDocFoot } from '../src/core/template/org.js';

let env: ReturnType<typeof setupEnv>;
beforeAll(() => {
  env = setupEnv(); // 결재선 = ['담당', '팀장', '과장']
});

describe('ORG-LINE 결재선 첫 칸이 기안자 자리', () => {
  it('기안문 결문에 기안자가 한 번만 (시작 서식으로 만든 기안문)', async () => {
    const r = await call('template_starter', { preset: 'official', output_path: join(env.out, '기안문.hwpx') });
    const buf = readFileSync(r.output_path);
    const md = (await parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)).markdown ?? '';
    const line = md.split('\n').find((l) => l.includes('김가온')) ?? '';
    expect(line).toMatch(/김가온.*팀장.*과장/);
    expect(line).not.toMatch(/담당/);
  }, 60_000);

  it('검토자·결재권자는 결재자만으로, 결재란 칸(결재직위N)은 적은 그대로', () => {
    expect(orgAutofill(['기안자', '검토자', '결재권자', '결재직위1', '결재직위2']).values).toEqual({
      기안자: '주무관 김가온', 검토자: '팀장', 결재권자: '과장', 결재직위1: '담당', 결재직위2: '팀장',
    });
  });

  it.each([
    [['담당', '팀장', '과장'], ['주무관 김가온', '팀장', '과장']],
    [['담 당', '팀장', '과장'], ['주무관 김가온', '팀장', '과장']],
    [['기안자', '과장'], ['주무관 김가온', '과장']],
    [['주무관', '팀장'], ['주무관 김가온', '팀장']],
    // 결재자만 적은 결재선은 그대로
    [['팀장', '과장'], ['주무관 김가온', '팀장', '과장']],
    // "담당관"은 직위(기획담당관)라 기안자 자리가 아니다
    [['담당관', '국장'], ['주무관 김가온', '담당관', '국장']],
  ])('결재선 %j → 결문 %j', (line, approvers) => {
    expect(orgDocFoot({ ...ORG, approval_line: line })?.approvers).toEqual(approvers);
  });

  it('기안자 정보가 없으면 첫 칸 이름을 기안자 자리에 그대로 둔다', () => {
    expect(orgDocFoot({ ...ORG, position: '', person: '', approval_line: ['담당', '팀장', '과장'] })?.approvers).toEqual(['담당', '팀장', '과장']);
  });

  it('결재자만 적은 사람의 검토자·결재권자는 그대로', async () => {
    await updateSettings({ org: { ...ORG, approval_line: ['팀장', '국장', '부시장'] } });
    try {
      expect(orgAutofill(['검토자', '결재권자']).values).toEqual({ 검토자: '팀장 국장', 결재권자: '부시장' });
    } finally {
      await updateSettings({ org: ORG });
    }
  });
});

describe('ORG-HEAD 발신명의', () => {
  it.each([
    ['가온시의회', '가온시의회의장'],
    ['가온구의회', '가온구의회의장'],
    ['가온도의회', '가온도의회의장'],
    ['가온시 가온1동 행정복지센터', '가온시 가온1동장'],
    ['가온1동행정복지센터', '가온1동장'],
    ['가온1동주민센터', '가온1동장'],
    ['가온군 가온읍 행정복지센터', '가온군 가온읍장'],
    ['가온면 행정복지센터', '가온면장'],
    // 바뀌지 않는 것
    ['가온시', '가온시장'],
    ['가온시의회의장', '가온시의회의장'],
    ['가온1동장', '가온1동장'],
  ])('%s → %s', (name, head) => {
    expect(headTitle(name)).toBe(head);
  });
});

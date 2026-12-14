/** 65차: 결재 전 점검이 낱말 끝 글자만 보고 맞게 쓴 글을 고치라고 했다.
 *  "보조금 2차"의 '금'을 금액 앞 '금'으로 읽어 "보조금2차"로 붙였고, 실제 공문 2건(계약보증금 280,430,700원·보조금 2차)에서도 그렇게 나왔다.
 *  쉬운 말 고치기는 뒤에 붙은 조사·접미사를 보지 않아 "그 밖의의 사항"·"다음 해도 1월까지"·"여름철가"를 만들었다 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { beforeAll, describe, expect, it } from 'vitest';
import { lintDoc, lintFix, lintText } from '../src/core/gongmun/lint.js';
import { lintFindings } from '../src/core/inspect/index.js';
import { setupEnv } from './doc-helpers.js';

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const geum = (line: string) => lintText(line, { parsed: true }).filter((f) => f.rule === 'MONEY_GEUM_SP');

describe("'금'으로 끝나는 낱말 뒤의 숫자", () => {
  it.each([
    '보조금 2차 교부', '보조금 5,000,000원을 교부', '계약보증금 280,430,700원', '요금 3회 체납', '임금 3개월분', '지금 3층 회의실', '입금 2026. 12. 1.', '벌금 500만원',
  ])('%s: 지적하지 않는다', (line) => {
    expect(geum(line)).toEqual([]);
  });

  it.each(['매주 화·금 14시부터 운영', '상담: 월, 금 10:00'])('%s: 요일 금은 금액이 아니다', (line) => {
    expect(geum(line)).toEqual([]);
  });

  it('홀로 쓴 금액 앞 금과 일금은 그대로 붙여 쓰라고 한다', () => {
    expect(geum('교부액: 금 1,000,000원')[0]?.fix).toEqual({ from: '금 1', to: '금1' });
    expect(geum('일금 5,000,000원정')[0]?.fix).toEqual({ from: '일금 5', to: '일금5' });
    expect(geum('금 300만원을 지급')[0]?.fix).toEqual({ from: '금 300만원을', to: '금300만원을' });
    expect(geum('보조금 2차분 금 2,000,000원')).toHaveLength(1);
    // 단위가 여러 번 나오는 금액을 금액으로 못 알아봐 맞는 지적까지 사라졌다(재검토)
    for (const won of ['금 1억 2천만원', '금 1억 5,000만원', '금 3백5십만원', '금 100만 5천원', '일금 1억 2,000만원정', '금 2억 3천 5백만 원']) expect(geum(won), won).toHaveLength(1);
  });

  it('숫자 대조까지 하는 점검(결재 전 점검)과 AI 검토의 표기 검사도 같다', async () => {
    const text = '1. 민간단체 보조금 2차 교부를 알려드립니다.\n2. 콜센터는 24시간 운영합니다.';
    const r = await lintDoc({ text, numbers: true });
    expect(r.findings.filter((f) => f.rule === 'MONEY_GEUM_SP')).toEqual([]);
    expect(lintFindings(text, true).filter((f) => /^(MONEY_GEUM_SP|TIME_24H)$/.test(f.rule))).toEqual([]);
  });

  it('자동으로 고친 사본에 "보조금 2차"가 그대로 있다', async () => {
    const path = join(env.work, '보조금.hwpx');
    const md = '제목 민간단체 보조금 2차 교부 알림\n\n1. 체납 요금 3회 이상인 단체는 뺍니다.\n\n2. 교부액은 금 1,000,000원(금일백만원)입니다.';
    writeFileSync(path, Buffer.from(await markdownToHwpx(md)));
    const fixes = (await lintDoc({ path })).findings.flatMap((f) => (f.fix ? [f.fix] : []));
    const out = await lintFix({ path, fixes, output_path: join(env.out, '보조금_고침.hwpx') });
    const back = await parse(readFileSync(out.output_path));
    expect(back.success && back.markdown).toContain('보조금 2차 교부');
    expect(back.success && back.markdown).toContain('요금 3회');
    expect(back.success && back.markdown).toContain('금1,000,000원(금일백만원)');
  });
});

describe('쉬운 말로 바꾼 값은 그대로 넣어도 바른 문장일 때만 준다', () => {
  const plain = (line: string) => lintText(line, { parsed: true }).find((f) => f.rule === 'PLAIN_LANGUAGE');

  it.each([
    ['여타의 사항은 문의', '여타 → 그 밖의'], ['익년도 1월까지 제출', '익년 → 다음 해'], ['금년도 예산', '금년 → 올해'],
    ['자료 송부 바랍니다', '송부 → 보냄'], ['자료를 송부 및 회신', '송부 → 보냄'], ['결과 송부를 요청', '송부 → 보냄'], ['요망 사항', '요망 → 바람'],
    ['차후에 협의', '차후 → 앞으로'], ['제반을 검토', '제반 → 여러'],
  ])('%s: 고칠 값 없이 예시로만', (line, suggestion) => {
    expect(plain(line)?.fix).toBeUndefined();
    expect(plain(line)?.suggestion).toBe(suggestion);
  });

  it.each(['하절기(6월~8월)는 9시부터', '하절기(6~9월)를 맞아', '**하절기**가 지나', '하절기가 시작되는 시기', '동절기를 앞두고', '금년은 예산이 줄어', '작일은 휴무', '금회는 제외', '차기로 미룸'])('%s: 받침이 달라 조사가 어긋나면 고칠 값이 없다', (line) => {
    expect(plain(line)).toBeDefined();
    expect(plain(line)?.fix).toBeUndefined();
  });

  it.each([
    ['익일까지 제출', '익일까지', '다음 날까지'], ['익일은 휴무', '익일은', '다음 날은'], ['금번에 교부', '금번에', '이번에'], ['여타 사항은 문의', '여타', '그 밖의'],
    ['붙임 제반 규정을 준수', '제반', '여러'], ['하절기 근무 시간', '하절기', '여름철'], ['하절기에 운영', '하절기에', '여름철에'], ['하절기로 한정', '하절기로', '여름철로'],
    ['금년 하반기', '금년', '올해'], ['금일도 운영', '금일도', '오늘도'], ['명년도 예산', '명년도', '내년도'], ['하절기(6월~8월)에는 휴무', '하절기', '여름철'], ['1부(별도 송부). 끝.', '송부', '보냄'], ['기한 내 제출 요망', '요망', '바람'], ['차후 일정', '차후', '앞으로'],
  ])('%s: %s → %s', (line, from, to) => {
    expect(plain(line)?.fix).toEqual({ from, to });
  });

  it('다른 낱말 고치기도 조사가 어긋나면 고칠 값을 주지 않는다', () => {
    const fix = (line: string, rule: string) => lintText(line, { parsed: true }).find((f) => f.rule === rule);
    expect(fix('장애자가 이용하는 시설', 'DISCRIMINATORY_TERM')).toMatchObject({ suggestion: '장애자 → 장애인' });
    expect(fix('장애자가 이용하는 시설', 'DISCRIMINATORY_TERM')?.fix).toBeUndefined();
    expect(fix('장애자였던 분', 'DISCRIMINATORY_TERM')?.fix).toBeUndefined();
    expect(fix('장애자 이용 시설', 'DISCRIMINATORY_TERM')?.fix).toEqual({ from: '장애자', to: '장애인' });
    expect(fix('카페트를 교체', 'LOANWORD_ERROR')?.fix).toBeUndefined();
    expect(fix('리모콘을 교체', 'LOANWORD_ERROR')?.fix).toEqual({ from: '리모콘을', to: '리모컨을' });
  });

  it('자동으로 고친 사본에 말이 안 되는 문장이 생기지 않는다', async () => {
    const path = join(env.work, '쉬운말.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx('1. 신청서는 익년도 1월까지 제출하고, 여타의 사항은 담당자에게 문의하시기 바랍니다.\n\n2. 금번 사업은 하절기가 지난 뒤 시작합니다.')));
    const fixes = (await lintDoc({ path })).findings.flatMap((f) => (f.fix ? [f.fix] : []));
    const out = await lintFix({ path, fixes, output_path: join(env.out, '쉬운말_고침.hwpx') });
    const back = await parse(readFileSync(out.output_path));
    const md = back.success ? back.markdown : '';
    expect(md).toContain('익년도 1월까지 제출하고, 여타의 사항은');
    expect(md).toContain('이번 사업은 하절기가 지난 뒤');
  });
});

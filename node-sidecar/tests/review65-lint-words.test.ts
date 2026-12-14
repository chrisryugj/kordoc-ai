/** 65차: 결재 전 점검이 낱말 끝 글자만 보고 맞게 쓴 글을 고치라고 했다.
 *  "보조금 2차"의 '금'을 금액 앞 '금'으로 읽어 "보조금2차"로 붙였고, 실제 공문 2건(계약보증금 280,430,700원·보조금 2차)에서도 그렇게 나왔다 */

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

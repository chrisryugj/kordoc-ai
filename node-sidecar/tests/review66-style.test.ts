/** 66차: 문서 만들기
 *  H1 기안문 견본으로 서식 맞추기: "□ 개요 / ○ 목적 / 1. 대상 / ○ 기간" 의 둘째 ○ 가 음수 단계가 되어 문서 전체가 "Invalid count value: -1" 로 실패했다
 *  M  탭으로 나눈 CSV 를 한글로 바꾸면 쉼표로만 읽어 금액이 칸 둘로 쪼개졌다 */
import { describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r66-style-');
const { normalizeContent } = await import('../src/core/style/normalize.js');
const { convert } = await import('../src/core/converter/index.js');

describe('기안문 서식의 단계', () => {
  it('법정 번호 목록 밖의 얕은 기호는 음수 단계가 되지 않는다', () => {
    const md = '# 점검 계획\n\n□ 추진 개요\n\n○ 목적: 시설 안전 확보\n\n1. 점검 대상 선정\n\n○ 기간: 6월 중\n';
    const r = normalizeContent(md, { textSource: false, headingsAsItems: true, depthOffset: 0, keepEndMark: true, legalDepth: true });
    expect(r.markdown).toContain('- 점검 대상 선정');
    expect(r.markdown).toContain('기간: 6월 중');
    expect(r.markdown.split('\n').every((l) => !/^ {16,}/.test(l))).toBe(true);
  });
  it('장이 바뀌면 법정 번호 아래로 옮기던 단계를 되돌린다', () => {
    const md = '# 계획\n\n1. 개요\n\n○ 목적\n\nⅡ. 추진 계획\n\n○ 일정\n';
    expect(() => normalizeContent(md, { textSource: false, headingsAsItems: false, depthOffset: 0, keepEndMark: true, legalDepth: true })).not.toThrow();
  });
});

describe('탭 CSV', () => {
  it('구분자를 골라 칸을 나눈다', async () => {
    const p = join(tempDir('kordoc-r66-csv-'), '탭.csv');
    writeFileSync(p, '이름\t부서\t금액\n홍길동\t총무과\t1,000\n');
    const j = await convert({ path: p, format: 'json', save: false });
    const t = JSON.parse(j.content).blocks[0].table;
    expect([t.rows, t.cols]).toEqual([2, 3]);
  });
});

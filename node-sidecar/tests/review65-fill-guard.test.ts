/** 65차 리뷰: 다른 칸 이름 막이
 *  줄 끝 칸에 인쇄된 이름표("주민등록번호(법인의 경우 법인등록번호)")를 옆 칸 값이 지우고 "다시 읽어 확인함" · "성명 : (서명 또는 인)" 칸에 들어간 직위
 *  명부로 여러 장(mail_merge)·AI 칸 채우기(template_fill)에는 그 막이가 없었다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { asksOther, isPrintedLabel } from '../src/core/fill/labels.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
const form = async (name: string, md: string) => {
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(`# 가온시 서식\n\n${md}`)));
  return p;
};
/** 줄에 빈칸이 없고 "전화번호" 옆이 줄 끝 이름표인 신청서 (이름 칸 안에 적게 된 서식) */
const LAST_LABEL = '| 신청인 | 전화번호 | 주민등록번호(법인의 경우 법인등록번호) |\n| --- | --- | --- |\n| 비고 | 접수 | |\n| 성명 | | |\n';
const SIGN = '| 구분 | 내용 |\n| --- | --- |\n| 직위 | 성명 :          (서명 또는 인) |\n| 신고인 | 성명 :          (서명 또는 인) |\n';

describe('양식 채우기: 줄 끝에 인쇄된 이름표', () => {
  it('전화번호 값이 줄 끝 "주민등록번호(…)" 이름을 지우지 않고 label_cells 로 알린다', async () => {
    const p = await form('등록신청서.hwpx', LAST_LABEL);
    const r = await call('form_fill', { input_path: p, values: { 전화번호: '02-123-4567', 성명: '박누리' }, output_path: join(env.out, '등록.hwpx') });
    expect(r.label_cells).toEqual([{ key: '전화번호', label: '주민등록번호(법인의 경우 법인등록번호)' }]);
    expect(r.filled.map((f: { label: string }) => f.label)).toEqual(['성명']);
  }, 60_000);

  it('"직위" 값은 "성명 : (서명 또는 인)" 칸에 넣지 않고, 사람을 부르는 "신고인" 값은 넣는다', async () => {
    const p = await form('결정서.hwpx', SIGN);
    const r = await call('form_fill', { input_path: p, values: { 직위: '주무관', 신고인: '박누리' }, output_path: join(env.out, '결정.hwpx') });
    expect(r.label_cells).toEqual([{ key: '직위', label: '성명 : (서명 또는 인)' }]);
    expect(r.filled.map((f: { label: string }) => f.label)).toEqual(['신고인']);
  }, 60_000);

  it('신문 등록 서식의 "제호" 이름 칸은 값 자리("제   호")가 아니다', async () => {
    const p = await form('신문등록.hwpx', '| 발행소 | | |\n| --- | --- | --- |\n| 등록 사항 | 종별 | 제호 |\n| 제호 | | |\n');
    const r = await call('form_fill', { input_path: p, values: { '등록 사항': '일간' }, output_path: join(env.out, '신문.hwpx') });
    expect(r.label_cells).toEqual([{ key: '등록 사항', label: '제호' }]);
  }, 60_000);

  it('이미 적힌 값은 이름표로 보지 않는다', () => {
    for (const v of ['박누리', '담당자', '대표자', '공무원', '가온시 총무과', '02-123-4567', '전화: 02-123-4567', '주소지원팀', '가온시 중앙로 1 (전화번호: )', '(전화번호: )', '년 월 일', '서울 상호저축은행']) expect(isPrintedLabel(v), v).toBe(false);
    for (const v of ['주민등록번호(법인의 경우 법인등록번호)', '직장전화 : 휴 대 폰 : E-mail :', '회사명 (전화번호: )', '직  업', '☎, 휴대폰, 팩스,']) expect(isPrintedLabel(v), v).toBe(true);
    expect(asksOther('연락처', '전화번호 :')).toBe(false);
    expect(asksOther('주소', '전화번호 :')).toBe(true);
  });
});

describe('상자 하나와 글이 든 칸', () => {
  it('화면이 보내는 "☑ 위 내용에 동의합니다" 는 상자만 바뀌고 동의 문구가 남는다', async () => {
    const p = await form('동의서.hwpx', '| 성명 | | 연락처 | |\n| --- | --- | --- | --- |\n| 동의 여부 | □ 위 내용에 동의합니다 | 비고 | |\n');
    const f = (await call('form_schema', { input_path: p })).fields.find((x: { label: string }) => x.label === '동의 여부');
    expect(f.type).toBe('checkbox');
    const r = await call('form_fill', { input_path: p, values: { '동의 여부': '☑ 위 내용에 동의합니다' }, output_path: join(env.out, '동의.hwpx') });
    expect(((await parse(readFileSync(r.output_path))) as { markdown: string }).markdown).toContain('| 동의 여부 | ☑ 위 내용에 동의합니다 |');
  }, 60_000);
});

describe('창을 연 사이 바뀐 양식', () => {
  it('칸 목록을 읽은 뒤 신청인·대리인 구분을 맞바꾸면 저장하지 않고 알리고, 지문이 같거나 없으면 저장한다', async () => {
    const md = (a: string, b: string) => `| 구분 | 성명 | 연락처 |\n| --- | --- | --- |\n| ${a} | | |\n| ${b} | | |\n`;
    const p = await form('구분.hwpx', md('신청인', '대리인'));
    const { stamp } = await call('form_schema', { input_path: p });
    expect(stamp).toMatch(/^[0-9a-f]{40}$/);
    const out = join(env.out, '구분_채움.hwpx');
    const save = (expect_stamp?: string) => call('form_fill', { input_path: p, values: { 성명: '박누리' }, output_path: out, ...(expect_stamp ? { expect_stamp } : {}) });
    expect((await save(stamp)).filled).toHaveLength(1);
    await form('구분.hwpx', md('대리인', '신청인'));
    const before = readdirSync(env.out).length;
    await expect(save(stamp)).rejects.toThrow(/채우기 창을 연 뒤 다른 프로그램에서 고쳐 저장한 양식/);
    expect(readdirSync(env.out)).toHaveLength(before);
    expect((await save()).filled).toHaveLength(1);
  }, 60_000);
});

describe('명부로 여러 장 · AI 칸 채우기도 같은 막이', () => {
  /** 이름 칸 안에 적게 된 서식: "성명(법인명)" 옆이 바로 주민등록번호 이름 칸 */
  const INSIDE = '| 주소 | | |\n| --- | --- | --- |\n| 건축주 | 성명(법인명) | 주민등록번호(법인의 경우 법인등록번호) |\n';
  const text = async (p: string) => ((await parse(readFileSync(p))) as { markdown: string }).markdown;

  it('명부 "성명(법인명)" 열이 옆 칸 이름을 지우지 않고 미리보기와 결과가 알린다', async () => {
    const p = await form('축조신고서.hwpx', INSIDE);
    const csv = join(env.work, '건축주.csv');
    writeFileSync(csv, '성명(법인명),주소\n박누리,가온시 중앙로 1\n최다온,가온시 북로 2\n');
    const want = [{ key: '성명(법인명)', label: '주민등록번호(법인의 경우 법인등록번호)' }];
    const plan = await call('mail_merge_plan', { template_path: p, data_path: csv });
    expect(plan.label_cells).toEqual(want);
    expect(plan.fields.find((f: { name: string }) => f.name === '성명(법인명)')?.column).toBeUndefined();
    const r = await call('mail_merge', { template_path: p, data_path: csv, output_dir: join(env.out, 'label') });
    expect(r.label_cells).toEqual(want);
    for (const [i, o] of r.outputs.entries()) {
      const md = await text(o);
      expect(md).toContain('주민등록번호(법인의 경우 법인등록번호)');
      expect(md).toContain(['가온시 중앙로 1', '가온시 북로 2'][i]);
    }
    // 그 열뿐인 명부는 만들지 않고 까닭을 알린다
    writeFileSync(csv, '성명(법인명)\n박누리\n');
    await expect(call('mail_merge', { template_path: p, data_path: csv, output_dir: join(env.out, 'label2') })).rejects.toThrow(/다른 칸 이름이나 고르기 표지가 적혀/);
  }, 60_000);

  it('"년 월 일 시 분"·"제 호" 는 값 자리라 명부 열을 그대로 넣는다', async () => {
    const p = await form('송달보고서.hwpx', '| 주소 | |\n| --- | --- |\n| 송달일시 | 년 월 일 시 분 |\n| 인가번호 | 제 호 |\n');
    const csv = join(env.work, '송달.csv');
    writeFileSync(csv, '송달일시,인가번호\n2026. 12. 14. 10:00,제2026-3호\n');
    const r = await call('mail_merge', { template_path: p, data_path: csv, output_dir: join(env.out, 'slot') });
    expect(r.label_cells).toBeUndefined();
    const md = await text(r.outputs[0]);
    expect(md).toContain('2026. 12. 14. 10:00');
    expect(md).toContain('제2026-3호');
  }, 60_000);

  it('template_fill 도 이름 칸을 지우지 않고 label_cells 로 알린다', async () => {
    const p = await form('축조신고서2.hwpx', INSIDE);
    const r = await call('template_fill', { path: p, values: { '성명(법인명)': '박누리', 주소: '가온시' }, output_path: join(env.out, '축조_채움.hwpx') });
    expect(r.label_cells).toEqual([{ key: '성명(법인명)', label: '주민등록번호(법인의 경우 법인등록번호)' }]);
    expect(r.filled).toEqual(['주소']);
    expect(await text(r.output_path)).toContain('주민등록번호(법인의 경우 법인등록번호)');
    await expect(call('template_fill', { path: p, values: { '성명(법인명)': '박누리' }, output_path: join(env.out, '축조_채움2.hwpx') })).rejects.toThrow(/다른 칸 이름이나 고르기 표지가 적혀/);
  }, 60_000);

  it('칸 안에 이름표나 고르기 표지가 있는 칸은 "서식에 없는 이름"이 아니라 label_cells 로 알린다', async () => {
    const p = await form('위임장.hwpx', '| 주소 | |\n| --- | --- |\n| 위임인 | 성 명 : (인)<br>주민등록번호 : |\n| 비고 | 성별<br>[ ] 남 [ ] 여 |\n');
    const values = { 위임인: '박누리', 비고: '없음', 주소: '가온시' };
    const want = [{ key: '위임인', label: '성 명 : (인) 주민등록번호 :' }, { key: '비고', label: '성별 [ ] 남 [ ] 여' }];
    const r = await call('template_fill', { path: p, values, output_path: join(env.out, '위임장_채움.hwpx') });
    expect(r.label_cells).toEqual(want);
    expect(r.unmatched).toEqual([]);
    expect(r.filled).toEqual(['주소']);
    const f = await call('form_fill', { input_path: p, values, output_path: join(env.out, '위임장_채움2.hwpx') });
    expect(f.label_cells).toEqual(want);
    expect(f.unmatched).toEqual([]);
  }, 60_000);
});

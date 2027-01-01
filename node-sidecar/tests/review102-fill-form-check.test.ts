/** 작업 AI·MCP 의 서식 채우기(fill_form)는 채운 문서를 눈으로 보지 못한다: 빈칸이 남거나 긴 값에 쪽이 늘어도
 *  "빈칸 n개 채움"으로만 알려, 덜 채운 서식을 다 됐다고 답했다 → 남은 빈칸 이름과 달라진 쪽 수를 함께 알린다 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, readBuiltinTemplate, resolveBuiltinTemplate } from 'kordoc';
import { call, sample, setupEnv } from './doc-helpers.js';
import { runWorkTool } from '../src/core/agent-tools/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let form: string;
beforeAll(async () => {
  form = join(setupEnv().work, '신청서.hwpx');
  writeFileSync(form, Buffer.from(await markdownToHwpx('# 신청서\n\n| 성명 | | 연락처 | |\n| --- | --- | --- | --- |\n| 주소 | | 사유 | |\n')));
});
const fill = (path: string, values: Record<string, string>) => runWorkTool('fill_form', { path, values }, call as never);

describe('fill_form 이 채운 뒤의 상태를 알린다', () => {
  it('남은 빈칸의 이름과 수', async () => {
    const r = await fill(form, { 성명: '김가온', 연락처: '031-000-0000' });
    expect(r.isError).toBeUndefined();
    expect(r.output).toMatch(/아직 빈칸\(.*지어내지 말 것\): 주소, 사유/);
    expect(r.summary).toContain('빈칸 2개 채움, 2개 남음');
    expect(r.output).not.toContain('쪽 수가');
  });

  it('다 채웠고 쪽 수가 그대로면 알림이 없다', async () => {
    const r = await fill(form, { 성명: '김가온', 연락처: '031-000-0000', 주소: '가온시 시청로 1', 사유: '이전' });
    expect(r.output).not.toMatch(/아직 빈칸|쪽 수가/);
    expect(r.summary).not.toMatch(/남음|쪽/);
  });

  it('긴 값 때문에 쪽이 늘면 전후 쪽 수', async () => {
    const r = await fill(form, { 사유: '청사 이전에 따른 주소 변경 신청입니다. '.repeat(400) });
    const [, before, after] = /쪽 수가 (\d+)쪽에서 (\d+)쪽으로 바뀜/.exec(r.output) ?? [];
    expect(Number(before)).toBe(1);
    expect(Number(after)).toBeGreaterThan(1);
    expect(r.summary).toContain(`1쪽 → ${after}쪽`);
  });

  it('쓰던 문서를 서식으로 주면 앞 사람 값이 남은 칸의 이름을 알린다 (값은 싣지 않는다)', async () => {
    const r = await fill(sample('3-민원서류_정보공개 청구서.hwpx'), { '청구인 성명': '홍가상' });
    expect(r.output).toMatch(/개인정보가 그대로 남은 칸\(.*\): 주민등록번호, 주소, 전화번호, 전자우편/);
    expect(r.output).not.toMatch(/남은 칸.*청구인 성명|010-2345|한빛로/);
  });

  it('다른 칸에 넣은 짧은 값이 앞 사람 번호 속 글자와 같아도 빠뜨리지 않는다', async () => {
    const r = await fill(sample('3-민원서류_정보공개 청구서.hwpx'), { '청구인 성명': '홍가상', '환불 계좌': '1' });
    expect(r.output).toMatch(/개인정보가 그대로 남은 칸\(.*\): 주민등록번호, 주소, 전화번호, 전자우편(\n|$)/);
  });

  it('누름틀 서식은 누름틀 이름으로 알리고, 화면에서 부른 채우기(check 없음)에는 싣지 않는다', async () => {
    const path = join(setupEnv().work, '기안문.hwpx');
    writeFileSync(path, Buffer.from(readBuiltinTemplate(resolveBuiltinTemplate('gian')!)));
    const r = await fill(path, { 제목: '청사 이전 안내' });
    expect(r.output).toMatch(/아직 빈칸\(.*\): .*수신자/);
    expect(r.output).not.toMatch(/아직 빈칸.*제목/);
    const plain = await call('template_fill', { path: form, values: { 성명: '김가온' } });
    expect([plain.left, plain.kept, plain.pages]).toEqual([undefined, undefined, undefined]);
  });
});

/** 글자로 적은 변수("{{성명}}")와 줄마다 반복하는 목록("{{#명단}} … {{/명단}}")이 있는 서식: 칸 찾기·채우기·명부·서식함·작업 도구 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { runWorkTool } from '../src/core/agent-tools/index.js';
import { placeholderFindings } from '../src/core/gongmun/consistency.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const LIST = `{{제목}}

| 담당자 |  |
|---|---|
| 연락처 | {{연락처}} |

| 연번 | 성명 | 소속 | 서명 |
|---|---|---|---|
| {{#명단}}{{@번호}} | {{성명}} | {{소속}} | {{/명단}} |

{{#비고}}비고: {{.}}{{/비고}}

{{#대면}}회의실로 오시기 바랍니다.{{/대면}}
`;
const ONE = '# 수료증\n\n성명: {{성명}}\n\n소속: {{소속}}\n\n{{#비고}}비고: {{.}}{{/비고}}\n\n위 사람은 교육을 마쳤습니다.\n';

let env: ReturnType<typeof setupEnv>;
let list = '', one = '', plain = '';
const make = async (name: string, md: string) => {
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(md)));
  return p;
};
const csv = (name: string, text: string) => { const p = join(env.work, name); writeFileSync(p, text); return p; };
const read = async (p: string) => { const r = await parse(readFileSync(p)); return r.success ? r.markdown : ''; };

beforeAll(async () => {
  env = setupEnv();
  list = await make('명단.hwpx', LIST);
  one = await make('수료증.hwpx', ONE);
  plain = await make('빈칸.hwpx', '# 확인서\n\n| 성명 |  |\n|---|---|\n| 소속 |  |\n');
});

describe('서식의 칸 목록', () => {
  it('변수를 빈칸으로, 목록은 따로 준다 (표기가 적힌 이름표 칸은 겹쳐 내지 않는다)', async () => {
    const r = await call('template_fields', { path: list });
    expect(r.fields.map((f: { name: string }) => f.name)).toEqual(['제목', '담당자', '연락처', '비고', '대면']);
    expect(r.fields.some((f: { value?: string }) => f.value?.includes('{{'))).toBe(false);
    expect(r.lists).toEqual([{ name: '명단', fields: ['성명', '소속'] }]);
  });

  it('채우기 창의 칸 목록도 같고, 켜고 끄는 글은 고르는 칸이다', async () => {
    const r = await call('form_schema', { input_path: list });
    expect(r.fields.map((f: { label: string }) => f.label)).toEqual(['제목', '담당자', '연락처', '비고', '대면']);
    expect(r.fields.every((f: { empty: boolean; value: string }) => f.empty && !f.value)).toBe(true);
    expect(r.fields.find((f: { label: string }) => f.label === '대면')).toMatchObject({ type: 'checkbox', var: 'check' });
    expect(r.fields.find((f: { label: string }) => f.label === '담당자').var).toBeUndefined();
    expect(r.lists).toEqual([{ name: '명단', fields: ['성명', '소속'] }]);
  });

  it('변수가 없는 서식은 종전과 같다', async () => {
    const r = await call('template_fields', { path: plain });
    expect(r).toEqual({ fields: [{ name: '성명' }, { name: '소속' }] });
    expect(await call('form_schema', { input_path: plain })).not.toHaveProperty('lists');
  });
});

describe('서식 채우기', () => {
  const rows = { 명단: [{ 성명: '김가온', 소속: '총무과' }, { 성명: '이한빛', 소속: '재무과' }, { 성명: '', 소속: '' }] };

  it('template_fill: 이름표 칸·변수·목록을 한 번에 채우고 빈 줄은 넣지 않는다', async () => {
    const r = await call('template_fill', { path: list, values: { 제목: '회의 참석자', 담당자: '박하늘', 연락처: '031-000-0000', 대면: '예' }, rows, output_path: join(env.out, 'a.hwpx') });
    expect(r.filled_lists).toEqual([{ name: '명단', rows: 2 }]);
    expect(r.left).toBeUndefined();
    const md = await read(r.output_path);
    expect(md).not.toContain('{{');
    expect(md).toMatch(/\| 1 \| 김가온 \| 총무과 \|/);
    expect(md).toMatch(/\| 2 \| 이한빛 \| 재무과 \|/);
    expect(md).toMatch(/담당자 \| 박하늘/);
    expect(md).toContain('회의실로 오시기 바랍니다.');
    expect(md).not.toContain('비고:');
  });

  it('값을 받지 못한 변수와 목록은 남은 이름으로 알린다', async () => {
    const r = await call('template_fill', { path: list, values: { 제목: '회의 참석자' }, output_path: join(env.out, 'b.hwpx') });
    expect(r.left).toEqual(['연락처', '명단']);
    expect(await read(r.output_path)).toContain('{{연락처}}');
  });

  it('서식에 없는 목록 이름은 unmatched, 맞는 것이 하나도 없으면 파일을 만들지 않는다', async () => {
    const r = await call('template_fill', { path: one, values: { 성명: '김가온' }, rows: { 참석자: [{ 성명: '이한빛' }] }, output_path: join(env.out, 'c.hwpx') });
    expect(r.unmatched).toEqual(['참석자']);
    await expect(call('template_fill', { path: one, values: {}, rows: { 참석자: [{ 성명: '이한빛' }] } })).rejects.toThrow(/칸 이름: 성명, 소속, 비고\./);
  });

  it('form_fill: 줄이 늘어도 다시 읽어 확인한 것으로 낸다', async () => {
    const r = await call('form_fill', { input_path: list, values: { 제목: '회의 참석자', 담당자: '박하늘', 연락처: '031-000-0000' }, rows, output_path: join(env.out, 'd.hwpx') });
    expect(r.verification.reparse_ok).toBe(true);
    expect(r.filled_lists).toEqual([{ name: '명단', rows: 2 }]);
    expect(r.left_vars).toBeUndefined();
    expect(r.filled.filter((f: { source?: string }) => f.source === 'var').map((f: { label: string }) => f.label)).toEqual(['제목', '연락처']);
    expect(await read(r.output_path)).toMatch(/\| 2 \| 이한빛 \| 재무과 \|/);
  });

  it('빈 목록은 넣을 줄이 없다는 뜻이다: 그 목록 줄을 지우고 남은 이름으로 알리지 않는다', async () => {
    for (const r of [
      await call('template_fill', { path: list, values: {}, rows: { 명단: [] }, output_path: join(env.out, 'n1.hwpx') }),
      await call('form_fill', { input_path: list, values: {}, rows: { 명단: [] }, output_path: join(env.out, 'n2.hwpx') }),
    ]) {
      expect(r.filled_lists).toEqual([{ name: '명단', rows: 0 }]);
      expect(r.left ?? r.left_vars).toEqual(['제목', '연락처']);
      const md = await read(r.output_path);
      expect(md).not.toContain('명단');
      expect(md).toContain('연번');
    }
  });

  it('미리보기 그림 안내는 서식에서 고칠 곳이 아니다', async () => {
    const zip = await JSZip.loadAsync(readFileSync(one));
    zip.file('Preview/PrvImage.png', Buffer.from('iVBORw0KGgo=', 'base64'));
    const pictured = join(env.work, '그림.hwpx');
    writeFileSync(pictured, await zip.generateAsync({ type: 'nodebuffer' }));
    const r = await call('form_fill', { input_path: pictured, values: { 성명: '김가온', 소속: '총무과' }, output_path: join(env.out, 'p.hwpx') });
    expect(r.filled).toHaveLength(2);
    expect(r).not.toHaveProperty('var_notes');
  });

  it('form_fill: 목록만 넣어도 된다', async () => {
    const r = await call('form_fill', { input_path: list, values: {}, rows, output_path: join(env.out, 'e.hwpx') });
    expect(r.filled_lists).toEqual([{ name: '명단', rows: 2 }]);
    expect(r.left_vars).toEqual(['제목', '연락처']);
  });
});

describe('명부로 여러 장', () => {
  const people = '부서,성명,소속,연락처\n총무과,김가온,총무팀,031-000-0001\n총무과,이한빛,서무팀,031-000-0001\n재무과,박하늘,회계팀,031-000-0003\n';

  it('목록이 없는 변수 서식은 한 줄이 한 장이고, 빈 칸의 "비고" 글은 빠진다', async () => {
    const data_path = csv('one.csv', '성명,소속,비고\n김가온,총무과,\n이한빛,재무과,재발급\n');
    const plan = await call('mail_merge_plan', { template_path: one, data_path });
    expect(plan.lists).toBeUndefined();
    expect(plan.columns.map((c: { fields: string[] }) => c.fields)).toEqual([['성명'], ['소속'], ['비고']]);
    expect(plan.fields.some((f: { value?: string; clears?: boolean }) => f.value || f.clears)).toBe(false);
    const r = await call('mail_merge', { template_path: one, data_path, name_column: '성명' });
    expect(r.outputs.map((p: string) => basename(p))).toEqual(['김가온.hwpx', '이한빛.hwpx']);
    const [a, b] = await Promise.all(r.outputs.map(read));
    expect(a).toContain('성명: 김가온');
    expect(a).not.toContain('비고:');
    expect(a).not.toContain('{{');
    expect(b).toContain('비고: 재발급');
  });

  it('목록 서식은 명부 전체가 한 장이고, 줄마다 다른 값은 목록 밖의 칸에 넣지 않고 알린다', async () => {
    const data_path = csv('all.csv', people);
    const plan = await call('mail_merge_plan', { template_path: list, data_path });
    expect(plan.lists).toEqual([{ name: '명단', fields: [{ name: '성명', column: '성명' }, { name: '소속', column: '소속' }] }]);
    expect(plan.columns.find((c: { name: string }) => c.name === '성명')).toMatchObject({ fields: [], list: '명단', groups: 3 });
    expect(plan.columns.find((c: { name: string }) => c.name === '부서')).toMatchObject({ groups: 2 });
    const r = await call('mail_merge', { template_path: list, data_path });
    expect(r.outputs).toHaveLength(1);
    expect(r.mixed).toEqual(['연락처']);
    const md = await read(r.outputs[0]);
    expect(md).toMatch(/\| 3 \| 박하늘 \| 회계팀 \|/);
    expect(md).not.toContain('{{');
    expect(md).not.toContain('031-000-0001');
  });

  it('기준 열을 고르면 그 값마다 한 장이고 파일 이름도 그 값이다', async () => {
    const r = await call('mail_merge', { template_path: list, data_path: csv('by.csv', people), group_column: '부서' });
    expect(r.outputs.map((p: string) => basename(p))).toEqual(['총무과.hwpx', '재무과.hwpx']);
    expect(r.mixed).toBeUndefined();
    const [a, b] = await Promise.all(r.outputs.map(read));
    expect(a).toMatch(/\| 2 \| 이한빛 \| 서무팀 \|/);
    expect(a).not.toContain('박하늘');
    expect(a).toContain('031-000-0001');
    expect(b).toMatch(/\| 1 \| 박하늘 \| 회계팀 \|/);
    await expect(call('mail_merge', { template_path: list, data_path: csv('by2.csv', people), group_column: '팀' })).rejects.toThrow(/'팀' 열이 없습니다/);
  });
});

describe('서식함·작업 도구·점검', () => {
  it('변수 서식은 칸을 채우는 서식으로 나눈다', async () => {
    const a = await call('template_analyze', { path: list });
    expect(a).toMatchObject({ strategy: 'fill_fields', vars: true, lists: [{ name: '명단', fields: ['성명', '소속'] }] });
    expect(a.fields.map((f: { name: string }) => f.name)).toEqual(['제목', '담당자', '연락처', '비고', '대면']);
    const added = await call('template_add', { path: one, name: '수료증' });
    expect(added).toMatchObject({ has_fields: true, field_count: 3 });
    expect((await call('template_analyze', { path: plain })).vars).toBeUndefined();
  });

  it('작업 도구: 목록 항목을 보이고 줄을 받아 채우며, 꼴이 다르면 만들지 않는다', async () => {
    const seen = await runWorkTool('form_fields', { path: list }, call as never);
    expect(seen.output).toContain('- 명단 [목록: fill_form 의 rows 로. 항목: 성명, 소속]');
    const done = await runWorkTool('fill_form', { path: list, values: { 제목: '회의 참석자' }, rows: { 명단: [{ 성명: '김가온', 소속: '총무과' }] } }, call as never);
    expect(done.output).toContain('목록: 명단 1줄');
    expect(done.output).toMatch(/아직 빈칸[^\n]*연락처/);
    expect(await read(done.files![0])).toMatch(/\| 1 \| 김가온 \| 총무과 \|/);
    const odd = await runWorkTool('fill_form', { path: list, values: {}, rows: { 명단: ['김가온'] } }, call as never);
    expect(odd).toMatchObject({ isError: true });
    // 모델이 빈 목록을 습관처럼 붙여 보내도 목록 줄을 지우지 않는다
    const bare = await runWorkTool('fill_form', { path: list, values: { 제목: '회의 참석자' }, rows: { 명단: [] } }, call as never);
    expect(await read(bare.files![0])).toContain('{{#명단}}');
    expect(odd.output).toContain('목록 "명단" 의 꼴');
  });

  it('결재 전 점검은 글자로 남은 변수를 알린다', async () => {
    const found = placeholderFindings(await read(one)).map((f) => f.excerpt);
    expect(found).toContain('{{성명}}');
    expect(placeholderFindings('수식 {a} 와 { b } 는 변수가 아니다')).toEqual([]);
  });
});

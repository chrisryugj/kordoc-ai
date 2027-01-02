/** 62차 리뷰: 서식 채우기
 *  H1 띄어쓰기만 다른 두 칸("성 명"·"성명"): kordoc 은 띄어쓰기를 지운 이름으로 칸을 찾아 뒤 줄 칸 값이 앞 줄 칸에 들어갔는데 "다시 읽어 확인함".
 *     칸 목록 자리(places)를 같이 받아 다른 줄에 들어가면 넣지 않고 misplaced 로 알린다
 *  M  넣을 칸에 원래 있던 글이 다른 칸 이름("연락처" 기존 값 "국적")이면 넣지 않고 label_cells 로 알린다
 *  H2 "[ ] 책임 [ ] 참여" 꼴 선택지 칸: 칸을 못 찾거나 칸 글이 통째로 바뀌었다. 칸 목록 자리 칸의 상자 글자만 바꾼다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import JSZip from 'jszip';
import { call, corpus, hasCorpus, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const form = async (name: string, md: string) => {
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(`# 가온시 서식\n\n${md}`)));
  return p;
};
const licbyl = (key: string) => {
  const f = readdirSync(corpus('licbyl')).find((x) => x.startsWith(key) && x.endsWith('.hwpx'))!;
  const p = join(env.work, `${key}.hwpx`);
  copyFileSync(corpus(`licbyl/${f}`), p);
  return p;
};
/** 채운 문서의 표 칸 글(띄어쓰기 지움, 표 차례는 target 과 같다) */
const cellsOf = async (b64: string) => {
  const b = Buffer.from(b64, 'base64');
  const r = await parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, { layoutTables: 'keep', keepTrailingEmptyCols: true });
  const out: string[][][] = [];
  const walk = (bl: any[]) => { for (const x of bl) { if (x.type !== 'table' || !x.table) continue; out.push(x.table.cells.map((rw: any[]) => rw.map((c) => (c?.text ?? '').replace(/\s+/g, '')))); for (const rw of x.table.cells) for (const c of rw) if (c?.blocks?.length) walk(c.blocks); } };
  if (r.success) walk(r.blocks);
  return out;
};
type Field = { label: string; row: number; col: number; table?: number };
const placesOf = (fields: Field[], ...names: string[]) => Object.fromEntries(names.map((n) => [n, fields.filter((f) => f.label === n).map(({ row, col, table }) => ({ row, col, table }))]));
/** 사망자 표(머리 "성명")와 신고인 표(머리 "성 명"): 같은 행·열에 칸이 있어 표 번호까지 봐야 가린다 */
const TWO_TABLES = '| 구분 | 성명 | 생년월일 |\n| --- | --- | --- |\n| 사망자 | 홍길동 | |\n\n| 신고인 | 성 명 | 주 소 |\n| --- | --- | --- |\n| | | |\n';

describe('H1 띄어쓰기만 다른 칸 이름: 칸 목록 자리와 다른 표·줄에 넣지 않는다', () => {
  it('form_schema 가 칸마다 표 번호를 준다', async () => {
    const p = await form('신고서표.hwpx', TWO_TABLES);
    const fields = (await call('form_schema', { input_path: p })).fields as Field[];
    expect(fields.find((f) => f.label === '성 명')?.table).toBe(1);
    expect(fields.find((f) => f.label === '사망자')?.table).toBe(0);
  }, 60_000);

  it('합성 서식: 신고인 "성 명" 값이 사망자 "성명" 칸(이름 "홍길동")을 덮지 않고 misplaced 로 알린다', async () => {
    const p = await form('신고서.hwpx', TWO_TABLES);
    const fields = (await call('form_schema', { input_path: p })).fields as Field[];
    const r = await call('form_fill', { input_path: p, values: { '성 명': '신고인이름' }, places: placesOf(fields, '성 명'), dry_run: true });
    // 옛 코드: places 를 모르고 사망자 표 1행 1열("홍길동")에 넣고 다시 읽어 확인함
    expect(r.misplaced).toEqual(['성 명']);
    expect(r.filled).toEqual([]);
    const all = (await cellsOf(r.doc_b64)).flat(2).join('|');
    expect(all).not.toContain('신고인이름');
    expect(all).toContain('홍길동');
    // 제 칸이 제 표·줄이면 그대로 넣는다
    const ok = await call('form_fill', { input_path: p, values: { '주 소': '가온시' }, places: placesOf(fields, '주 소'), dry_run: true });
    expect(ok.misplaced).toBeUndefined();
    expect(ok.filled.map((f: { target: { table: number; row: number } }) => `${f.target.table}:${f.target.row}`)).toEqual(['1:1']);
  }, 60_000);

  it('places 를 주지 않으면(서식함·명부) 예전처럼 넣는다', async () => {
    const p = await form('신고서2.hwpx', TWO_TABLES.replace('홍길동', ''));
    const r = await call('form_fill', { input_path: p, values: { '성 명': '신고인이름' }, dry_run: true });
    expect(r.misplaced).toBeUndefined();
    expect(r.filled.length).toBe(1);
  }, 60_000);

  it.skipIf(!hasCorpus('licbyl'))('사망(경위)신고서 실서식: 표 번호까지 칸 목록과 같다', async () => {
    const fields = (await call('form_schema', { input_path: licbyl('14271745') })).fields as Field[];
    expect(fields.find((f) => f.label === '성 명')?.table).toBe(0);
  }, 60_000);

  const DEATH = '14271745';
  const ENGINEER = '18380135';
  it.skipIf(!hasCorpus('licbyl'))('사망(경위)신고서: 신고인 줄(13행) 값이 사망자 줄(5·19행)에 들어가지 않는다', async () => {
    const p = licbyl(DEATH);
    const fields = (await call('form_schema', { input_path: p })).fields as Field[];
    const values = { 주민등록번호: '111111-1111111', '주 소': '신고인주소', '전화/ 휴대전화': '010-1111-2222' };
    const r = await call('form_fill', { input_path: p, values, places: placesOf(fields, ...Object.keys(values)), dry_run: true });
    // 옛 코드: 주민등록번호 → 5행, 주 소 → 19행, misplaced 없음, 다시 읽어 확인함
    for (const f of r.filled) expect(f.target.row).toBe(13);
    expect(r.misplaced).toEqual(expect.arrayContaining(['주민등록번호', '주 소']));
    const all = (await cellsOf(r.doc_b64)).flat(2).join('|');
    expect(all).not.toContain('111111-1111111');
    expect(all).not.toContain('신고인주소');
  }, 60_000);

  it.skipIf(!hasCorpus('licbyl'))('책임기술자 신청서: "구 분"(경력 24행) 값이 "구분"(교육 20행)에 들어가지 않는다', async () => {
    const p = licbyl(ENGINEER);
    const fields = (await call('form_schema', { input_path: p })).fields as Field[];
    const r = await call('form_fill', { input_path: p, values: { '구 분': '경력구분' }, places: placesOf(fields, '구 분'), dry_run: true });
    expect(r.filled.every((f: { target?: { row: number } }) => f.target?.row === 24)).toBe(true);
    if (!r.filled.length) expect(r.misplaced).toEqual(['구 분']);
  }, 60_000);
});

describe('M 넣을 칸에 다른 칸 이름이 있으면 넣지 않는다', () => {
  it('합성 서식: "연락처" 옆이 "국적" 이름 칸이면 지우지 않고 label_cells 로 알린다', async () => {
    const p = await form('연락처.hwpx', '| 성명 | | 생년월일 | |\n| --- | --- | --- | --- |\n| 연락처 | 국적 | | |\n');
    const fields = (await call('form_schema', { input_path: p })).fields as Array<Field & { value: string }>;
    // kordoc 4.26.43 부터 "국적" 은 연락처의 값이 아니라 빈 칸의 이름이다
    expect(fields.map((f) => [f.label, f.value])).toEqual([['성명', ''], ['생년월일', ''], ['국적', '']]);
    const r = await call('form_fill', { input_path: p, values: { 연락처: '010-1234-5678' }, places: placesOf(fields, '연락처'), dry_run: true });
    // 옛 코드: "국적" 칸이 "010-1234-5678" 로 바뀌고 다시 읽어 확인함
    expect(r.label_cells).toEqual([{ key: '연락처', label: '국적' }]);
    expect(r.filled).toEqual([]);
    const all = (await cellsOf(r.doc_b64)).flat(2).join('|');
    expect(all).toContain('국적');
    expect(all).not.toContain('010-1234-5678');
    // 다른 값은 그대로 넣는다
    const ok = await call('form_fill', { input_path: p, values: { 성명: '홍길동', 연락처: '010-1234-5678' }, dry_run: true });
    expect(ok.filled.map((f: { label: string }) => f.label)).toEqual(['성명']);
    expect(ok.label_cells).toEqual([{ key: '연락처', label: '국적' }]);
  }, 60_000);

  it('"년 월 일" 날짜 자리는 칸 이름이 아니라 값 자리라 넣는다', async () => {
    const p = await form('날짜.hwpx', '| 등록일 | 년 월 일 | 사무소 등록번호 | |\n| --- | --- | --- | --- |\n| 비고 | | | |\n');
    const r = await call('form_fill', { input_path: p, values: { 등록일: '2026. 12. 12.' }, dry_run: true });
    expect(r.label_cells).toBeUndefined();
  }, 60_000);

  it.skipIf(!hasCorpus('licbyl'))('책임기술자 신청서: "연락처" 값이 "국적" 칸 이름을 지우지 않는다', async () => {
    const p = licbyl('18380135');
    const fields = (await call('form_schema', { input_path: p })).fields as Field[];
    const r = await call('form_fill', { input_path: p, values: { 연락처: '010-1234-5678' }, places: placesOf(fields, '연락처'), dry_run: true });
    expect(r.filled).toEqual([]);
    expect(r.label_cells?.[0]?.key).toBe('연락처');
    expect((await cellsOf(r.doc_b64))[0][6].join('|')).toContain('국적');
  }, 60_000);
});

describe('H2 "[ ] 책임 [ ] 참여" 꼴 선택지 칸: 고른 상자만 바꾼다', () => {
  /** 화면(choices.ts toggleChoice)이 보내는 값: i 번째 상자만 [√] */
  const pick = (v: string, i: number) => { let k = -1; return v.replace(/\[[^\S\n]*\]/g, (b) => (++k === i ? '[√]' : b)); };

  it('합성 서식: 선택지 글은 두고 고른 상자만 [√], 다른 칸은 그대로', async () => {
    const p = await form('구분.hwpx', '| 구분 | [ ] 책임 [ ] 참여 |\n| --- | --- |\n| 성명 | |\n');
    const fields = (await call('form_schema', { input_path: p })).fields as Array<Field & { value: string; type: string }>;
    const f = fields.find((x) => x.label === '구분')!;
    expect(f.type).toBe('checkbox');
    const r = await call('form_fill', { input_path: p, values: { 구분: pick(f.value, 1), 성명: '홍길동' }, places: placesOf(fields, '구분', '성명'), dry_run: true });
    expect(r.unmatched).toEqual([]);
    const hit = r.filled.find((x: { label: string }) => x.label === '구분');
    expect(hit.target).toMatchObject({ table: 0, row: f.row });
    const cell = (await cellsOf(r.doc_b64))[hit.target.table][hit.target.row][hit.target.col];
    expect(cell).toBe('[]책임[√]참여');
    expect(r.filled.map((x: { label: string }) => x.label).sort()).toEqual(['구분', '성명']);
  }, 60_000);

  const SUPERVISE = '17659045';
  const ENGINEER = '18380135';
  it.skipIf(!hasCorpus('licbyl'))('감리원 배치확인서 "용역구분": 칸 글이 "☑" 하나로 바뀌지 않고 띄어쓰기·문단도 그대로', async () => {
    const p = licbyl(SUPERVISE);
    const fields = (await call('form_schema', { input_path: p })).fields as Array<Field & { value: string }>;
    const f = fields.find((x) => x.label === '용역구분' && /\[\s*\]/.test(x.value))!;
    const r = await call('form_fill', { input_path: p, values: { 용역구분: pick(f.value, 1) }, places: placesOf(fields, '용역구분'), dry_run: true });
    const hit = r.filled[0];
    const after = (await cellsOf(r.doc_b64))[hit.target.table][hit.target.row][hit.target.col];
    // 옛 화면은 "☑" 를 보내 칸 글이 "☑" 하나가 됐고, 칸 글 전체를 보내도 kordoc 이 문단을 한 줄로 합쳤다
    expect(after).toContain('[√]통합감리');
    expect(after).toContain('[]단독감리');
    // 칸 XML 은 상자 글자만 바뀐다(원래 띄어쓰기·문단 그대로)
    const xml = await (await JSZip.loadAsync(Buffer.from(r.doc_b64, 'base64'))).file('Contents/section0.xml')!.async('string');
    expect(xml).toContain('<hp:t> [  ]단독감리     [√]통합감리    [  ]연차감리</hp:t>');
  }, 60_000);

  it.skipIf(!hasCorpus('licbyl'))('책임기술자 신청서 "정기안전점검": 칸을 못 찾지 않고 제 줄 칸에 넣는다', async () => {
    const p = licbyl(ENGINEER);
    const fields = (await call('form_schema', { input_path: p })).fields as Array<Field & { value: string }>;
    const f = fields.find((x) => x.label === '정기안전점검')!;
    const r = await call('form_fill', { input_path: p, values: { 정기안전점검: pick(f.value, 0) }, places: placesOf(fields, '정기안전점검'), dry_run: true });
    // 옛 코드: unmatched ["정기안전점검"]
    expect(r.unmatched).toEqual([]);
    expect(r.filled[0].target).toMatchObject({ table: 0, row: 29, col: 6 });
    const t = (await cellsOf(r.doc_b64))[0];
    expect(t[29][6]).toBe('[√]책임[]참여');
    expect(t[29][24]).toBe('[]책임[]참여');
  }, 60_000);
});

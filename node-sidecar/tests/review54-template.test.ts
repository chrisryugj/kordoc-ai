/** 54차 리뷰: 서식함
 *  TPL-HWP3 한글 97 이전 판(HWP 3.0) .hwp·HWPML(.hml)을 넣으면 "서식은 HWP·HWPX 파일만 됩니다."(넣은 것이 .hwp 인데) 할 일도 없었다
 *  TPL-NOTHWPX 이름만 .hwpx 인 엑셀이 "서식함에 넣었습니다"로 등록됐다 (내용 형식을 보지 않았다)
 *  TPL-INDEX 서식함 목록(templates/index.json)이 깨지면 보기는 말없이 내 서식을 빼고, 다음 등록이 깨진 목록을 옆으로 옮긴 뒤 새로 시작해
 *    앞서 넣은 서식 사본이 폴더에 남은 채 다시는 목록에 나오지 않았다 → 폴더의 사본으로 목록을 다시 세운다 */

import { describe, it, expect, beforeAll } from 'vitest';
import { copyFileSync, existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildXlsx } from '../src/core/excel/xlsx.js';
import { rhwpConvert } from '../src/core/render/rhwp.js';
import { call, corpus, hasCorpus, sample, setupEnv } from './doc-helpers.js';

const SAMPLE = sample('2-결재전점검_연습.hwpx');
const HWP3 = 'hwp3/assembly.go.kr-공개경쟁채용시험응시원서.hwp';
const fail = async (p: Promise<unknown>) => { try { await p; return ''; } catch (e) { return (e as Error).message; } };

let env: ReturnType<typeof setupEnv>;
beforeAll(() => {
  env = setupEnv();
});

const lib = () => join(env.data, 'templates');
const userNames = async () => (await call('template_library')).templates.filter((t: { source: string }) => t.source === 'user').map((t: { name: string }) => t.name);
const copies = () => (existsSync(lib()) ? readdirSync(lib()).filter((f) => /^[0-9a-f]{8}\.hwpx?$/.test(f)) : []);

describe('TPL-HWP3 넣을 수 없는 한글 형식은 할 일을 알린다', () => {
  it('HWP 3.0 서명으로 시작하는 .hwp', async () => {
    const p = join(env.work, '응시원서.hwp');
    writeFileSync(p, Buffer.concat([Buffer.from('HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05', 'latin1'), Buffer.alloc(200)]));
    expect(await fail(call('template_add', { path: p }))).toMatch(/HWP 3\.0.*HWPX로 저장한 뒤 넣으세요/);
    expect(copies()).toEqual([]);
  });

  it.skipIf(!hasCorpus(HWP3))('실제 HWP 3.0 서식 (코퍼스)', async () => {
    const p = join(env.work, '응시원서(실물).hwp');
    copyFileSync(corpus(HWP3), p);
    expect(await fail(call('template_add', { path: p }))).toMatch(/HWP 3\.0.*HWPX로 저장한 뒤 넣으세요/);
  }, 60_000);

  it('HWPML(.hml)', async () => {
    const p = join(env.work, '서식.hml');
    writeFileSync(p, '<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.8"><HEAD/><BODY/></HWPML>');
    expect(await fail(call('template_add', { path: p }))).toMatch(/HWPML.*HWPX로 저장한 뒤 넣으세요/);
  });
});

describe('TPL-NOTHWPX 내용이 한글 문서가 아니면 넣지 않는다', () => {
  it('이름만 .hwpx·.hwp 인 엑셀', async () => {
    const xlsx = await buildXlsx([{ name: '출장', rows: [['성명', '출장지'], ['', '']] }]);
    for (const name of ['출장신청서.hwpx', '출장신청서.hwp']) {
      const p = join(env.work, name);
      writeFileSync(p, xlsx);
      expect(await fail(call('template_add', { path: p })), name).toMatch(/내용은 엑셀 파일이라 서식으로 넣지 않았습니다.*넣으세요/);
    }
    expect(copies()).toEqual([]);
    expect(await userNames()).toEqual([]);
  });

  it('이름과 내용이 다른 한글 문서는 내용대로 받고 사본은 내용에 맞는 확장자로 (이름 .hwp·내용 HWPX, 이름 .hwpx·내용 HWP)', async () => {
    const normal = join(env.work, '보통.hwpx');
    copyFileSync(SAMPLE, normal);
    const want = await call('template_add', { path: normal });
    const a = join(env.work, '확장자 틀림.hwp');
    copyFileSync(SAMPLE, a);
    const got = await call('template_add', { path: a });
    expect(got).toMatchObject({ name: '확장자 틀림', format: 'hwpx', field_count: want.field_count, has_fields: want.has_fields });
    expect(got.path).toMatch(/[0-9a-f]{8}\.hwpx$/);
    // 내용이 HWP(한글 5)인데 이름이 .hwpx: HWPX 사본으로 바꿔 둔다
    const b = join(env.work, '내용은 HWP.hwpx');
    writeFileSync(b, await rhwpConvert(new Uint8Array(readFileSync(SAMPLE)), 'hwp'));
    const got2 = await call('template_add', { path: b });
    expect(got2).toMatchObject({ name: '내용은 HWP', format: 'hwpx' });
    expect(readFileSync(got2.path).subarray(0, 2).toString('latin1')).toBe('PK');
    for (const t of [want, got, got2]) await call('template_remove', { id: t.id });
  }, 60_000);

  it('template_analyze 도 같은 판정', async () => {
    const p = join(env.work, '분석.hwpx');
    writeFileSync(p, await buildXlsx([{ name: 'a', rows: [['a']] }]));
    expect(await fail(call('template_analyze', { path: p }))).toMatch(/내용은 엑셀/);
  });
});

describe('TPL-INDEX 깨지거나 없어진 서식함 목록은 폴더의 사본으로 다시 세운다', () => {
  it('쓰다 끊긴 목록: 보기와 다음 등록 뒤에도 앞서 넣은 서식이 이름 그대로', async () => {
    const a = join(env.work, '출장 신청서.hwpx');
    copyFileSync(SAMPLE, a);
    const first = await call('template_add', { path: a });
    const index = join(lib(), 'index.json');
    writeFileSync(index, readFileSync(index, 'utf-8').slice(0, 60));
    expect(await userNames()).toEqual(['출장 신청서']);
    expect(readdirSync(lib()).some((f) => f.startsWith('index.json.broken-'))).toBe(true);
    const b = join(env.work, '회의 결과 보고.hwpx');
    copyFileSync(SAMPLE, b);
    await call('template_add', { path: b });
    expect((await userNames()).sort()).toEqual(['출장 신청서', '회의 결과 보고']);
    // 되살린 줄로 채우기·지우기가 된다 (분석 결과·경로가 그대로)
    const back = (await call('template_library')).templates.find((t: { id: string }) => t.id === first.id);
    expect(back).toMatchObject({ path: first.path, field_count: first.field_count, category: first.category });
    expect(await call('template_remove', { id: first.id })).toBe(true);
    expect(existsSync(join(lib(), `${first.id.slice(5)}.json`))).toBe(false);
    expect(await userNames()).toEqual(['회의 결과 보고']);
  }, 60_000);

  it('예전 판이 넣은 서식(사본 옆 기록 없음)은 깨진 목록 글에서 이름을 건지고, 그것도 없으면 "되살린 서식"', async () => {
    const olds = [];
    for (const name of ['연가 신청서', '복무 점검표']) {
      const p = join(env.work, `${name}.hwpx`);
      copyFileSync(SAMPLE, p);
      olds.push(await call('template_add', { path: p }));
    }
    for (const t of olds) unlinkSync(join(lib(), `${t.id.slice(5)}.json`));
    const index = join(lib(), 'index.json');
    const text = readFileSync(index, 'utf-8');
    // 앞 서식의 이름까지만 남고 뒤 서식 줄은 잘렸다
    writeFileSync(index, text.slice(0, text.indexOf('"연가 신청서"') + 40));
    const names = await userNames();
    expect(names).toContain('회의 결과 보고');
    expect(names).toContain('연가 신청서');
    expect(names.filter((n: string) => /^되살린 서식 \d+$/.test(n))).toHaveLength(1);
    expect(names).toHaveLength(3);
  }, 60_000);

  it('목록 파일이 없어지면(다시 세우다 끊김 등) 사본으로 다시 세운다', async () => {
    const before = (await userNames()).sort();
    unlinkSync(join(lib(), 'index.json'));
    expect((await userNames()).sort()).toEqual(before);
    expect(existsSync(join(lib(), 'index.json'))).toBe(true);
  }, 60_000);
});

/** 44차 리뷰: 우리 기관 문서 모음
 *  AI 지시문의 사람 이름 · 기안문 두문·결문 줄 · 제목 · 갈래 판정 · 암호·배포용 안내 · 동시 넣기 까닭 · 짧은 문서 중복 · 목록 칸 검사 · 링크 · 고아 사본 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as CFB from 'cfb';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn(), sendToken: vi.fn() }));

import { phraseLines, skeletonOf } from '../src/core/org-corpus/index.js';
import { guessPreset } from '../src/core/gongmun/index.js';
import { dataDir } from '../src/infra/config.js';

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe('44차: 사람 이름 거르기', () => {
  const NAMES = /김가온|홍길동|이가온|박가온|최가람|정가온|한가온|John Smith|Kim Gaon|01012345678|행복로/;
  it.each([
    'ㅇ 조사자 : 소방위 김가온 외 3명',
    'ㅇ 김가온 외 3명 현장 확인',
    'ㅇ 홍길동님께서 요청한 사항',
    '□ 대상자: 최가람(가온동)',
    'ㅇ 수상자: 정가온, 한가온',
    '- 홍길동(주무관), 김가온(팀장)',
    'ㅇ 초청 연사: John Smith 교수',
    'ㅇ 발표자: Kim Gaon (가온대)',
    '홍길동 (인)',
    '기안 김가온 검토 이가온 결재 박가온',
    'ㅇ 김가온, 이가온, 박가온',
    'ㅇ 연락: 01012345678',
    'ㅇ 가온시 행복로 12, 101동 202호',
    '# 홍길동 표창 추천 결과 보고',
  ])('%s', (line) => {
    const md = `# 보고\n\n${line}\n`;
    expect([...skeletonOf(md), ...phraseLines(md)].join('\n')).not.toMatch(NAMES);
  });

  it('하위 항목은 부호와 이름표만 남기고, 윗 단계 제목은 그대로', () => {
    expect(skeletonOf('# 보고\n\n□ 추진 배경\n  ㅇ 장소: 시청 대회의실\n  ㅇ 현장 점검 실시')).toEqual(['# 보고', '□ 추진 배경', '  ㅇ 장소:', '  ㅇ …']);
  });

  it('기안문 두문·결문 줄은 자주 쓰는 표현에서 뺀다', () => {
    const md = ['수신 내부결재', '(경유)', '시행 총무과-1234 (2026. 10. 2.) 접수', '우 가온시 시청로 1 / www.gaon.example', '위 호와 관련하여 다음과 같이 보고합니다.'].join('\n');
    expect(phraseLines(md)).toEqual(['위 호와 관련하여 다음과 같이 보고합니다.']);
  });
});

describe('44차: 갈래 판정', () => {
  it('계획서 본문의 "보도자료 배포" 는 보도자료가 아니다', () => {
    const md = '# 2027년 가온 봄꽃 축제 추진 계획\n\n□ 추진 개요\n□ 세부 계획\n□ 홍보 계획\n  ㅇ 언론 보도자료 배포\n□ 행정 사항';
    expect(guessPreset(md)).toBe('plan');
  });
  it('"… 회의 결과 보고" 는 보고서, 안내 제목은 항목 수보다 먼저', () => {
    expect(guessPreset('# 정책 조정 회의 결과 보고\n\n□ 개요\n□ 논의 결과\n□ 향후 계획\n□ 행정 사항')).toBe('report');
    expect(guessPreset('# 2026년 하반기 정보보안 교육 안내\n\nㅇ 일시\nㅇ 장소\nㅇ 대상\nㅇ 내용')).toBe('notice');
  });
  it('앞머리의 보도참고자료·보도시점 표지는 보도자료', () => {
    expect(guessPreset('| 보도참고자료 |\n\n보도시점 2026. 9. 17.\n\n# 소비자단체와 소통')).toBe('press');
  });
});

describe('44차: 넣기', () => {
  it('기안문 제목은 "제목" 줄이다 (표어가 제목이 되지 않는다)', async () => {
    const off = (title: string) => `# ${title}\n\n수신 내부결재\n\n1. 관련: 가온시 총무과-1234(2026. 10. 5.)\n2. 다음과 같이 실시하고자 합니다.\n  가. 일시: 2026. 11. 6.(금) 14:00\n\n붙임  계획서 1부.  끝.\n`;
    const a = await call('generate_hwpx', { markdown: off('직원 정보화 교육 실시'), preset: 'official', slogan: '시민과 함께 여는 가온', output_path: join(env.work, '기안 제목.hwpx') });
    const add = await call('org_corpus_add', { paths: [a.output_path] });
    expect(add.corpus.docs.find((d: { path: string }) => d.path === a.output_path)?.title).toBe('직원 정보화 교육 실시');
  }, 60_000);

  it('암호 HWPX·배포용 HWP 는 할 일을 알린다', async () => {
    const zip = new JSZip();
    zip.file('mimetype', 'application/hwp+zip');
    zip.file('META-INF/manifest.xml', '<odf:manifest><odf:file-entry full-path="Contents/section0.xml"><odf:encryption-data checksum="x"/></odf:file-entry></odf:manifest>');
    zip.file('Contents/section0.xml', 'xx');
    const pw = join(env.work, '암호.hwpx');
    writeFileSync(pw, await zip.generateAsync({ type: 'nodebuffer' }));
    const cfb = CFB.utils.cfb_new();
    const fh = Buffer.alloc(256);
    fh.write('HWP Document File', 0, 'latin1');
    fh.writeUInt32LE(0x05000300, 32);
    fh.writeUInt32LE(0x04, 36);
    CFB.utils.cfb_add(cfb, '/FileHeader', fh);
    const dist = join(env.work, '배포용.hwp');
    writeFileSync(dist, CFB.write(cfb, { type: 'buffer' }) as Buffer);
    const add = await call('org_corpus_add', { paths: [pw, dist] });
    const why = Object.fromEntries(add.skipped.map((s: { path: string; reason: string }) => [s.path, s.reason]));
    expect(why[pw]).toMatch(/암호가 걸린 문서.*암호를 풀어/);
    expect(why[dist]).toMatch(/배포용.*일반 문서로 저장한/);
  }, 60_000);

  it('같은 파일을 동시에 두 번 넣으면 하나는 "이미 넣은 문서"로 알린다', async () => {
    const p = join(env.work, '동시.hwpx');
    writeFileSync(p, Buffer.from(await markdownToHwpx('# 동시 넣기 시험 보고\n\n□ 첫째 항목 내용\n□ 둘째 항목 내용\n□ 셋째 항목 내용', { gongmun: { preset: 'report' } })));
    const [a, b] = await Promise.all([call('org_corpus_add', { paths: [p] }), call('org_corpus_add', { paths: [p] })]);
    expect(a.added + b.added).toBe(1);
    expect([...a.skipped, ...b.skipped].map((s: { reason: string }) => s.reason)).toContain('이미 넣은 문서입니다.');
  }, 60_000);

  it('사본 자리가 심볼릭 링크여도 앱 데이터 밖 파일을 덮지 않는다', async () => {
    const p = join(env.work, '링크.hwpx');
    const bytes = Buffer.from(await markdownToHwpx('# 링크 시험 보고\n\n□ 하나\n□ 둘\n□ 셋', { gongmun: { preset: 'report' } }));
    writeFileSync(p, bytes);
    const outside = join(env.work, '바깥.txt');
    writeFileSync(outside, '바깥 파일');
    const id = (await import('node:crypto')).createHash('sha1').update(bytes).digest('hex').slice(0, 12);
    mkdirSync(join(dataDir(), 'org-corpus', 'files'), { recursive: true });
    symlinkSync(outside, join(dataDir(), 'org-corpus', 'files', `${id}.hwpx`));
    await call('org_corpus_add', { paths: [p] });
    expect(readFileSync(outside, 'utf8')).toBe('바깥 파일');
  }, 60_000);

  it('목록 칸이 빠지거나 꼴이 달라도 참고 글을 만들고, 목록에 없는 오래된 사본은 치운다', async () => {
    const idx = join(dataDir(), 'org-corpus', 'index.json');
    const c = JSON.parse(readFileSync(idx, 'utf8'));
    const d = c.docs.find((x: { kind: string }) => x.kind === 'report');
    delete d.skeleton; d.lines = 3; delete d.title;
    writeFileSync(idx, JSON.stringify(c));
    expect((await call('org_corpus_reference', { kind: 'report' })).text).toMatch(/보고서/);
    const orphan = join(dataDir(), 'org-corpus', 'files', 'abcdefabcdef.hwpx');
    writeFileSync(orphan, 'PK');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(orphan, old, old);
    await call('org_corpus_list', {});
    expect(existsSync(orphan)).toBe(false);
  }, 60_000);
});

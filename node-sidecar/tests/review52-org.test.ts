/** 52차 리뷰: 우리 기관 문서 모음
 *  H1 사람 이름이 AI 지시문(참고 글)에 실림(이름표 자리의 이름·부서가 붙은 직위·조사가 붙은 직위) · M1 목록이 깨지거나 문서를 뺀 읽기가 사본을 지움 ·
 *  L9 결재란 직위 줄이 제목으로 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, corpus, hasCorpus, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn(), sendToken: vi.fn() }));

import { phraseLines, skeletonOf } from '../src/core/org-corpus/index.js';
import { dataDir } from '../src/infra/config.js';

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const NAMES = /김가온|이누리|박하늘|최가람|남궁가온|이진원|정기수|조정자/;
const both = (md: string) => [...skeletonOf(md), ...phraseLines(md)].join('\n');
const hwpx = async (md: string) => Buffer.from(await markdownToHwpx(md, { gongmun: { preset: 'report' } } as never));
const twoHoursAgo = () => new Date(Date.now() - 2 * 60 * 60 * 1000);

describe('H1 이름표 자리의 사람 이름', () => {
  it.each([
    ['ㅇ 김가온: 주민참여예산 확대 필요', '발언자'],
    ['- 박하늘: 010-1234-5678', '연락처 줄'],
    ['ㅇ 최가람 : 청년 공간 조성 건의', '쌍점 앞 빈칸'],
    ['ㅇ 김○○: 현장 확인 결과 이상 없음', '가린 이름'],
    ['- 남궁가온: 회의 결과 공유', '두 글자 성'],
    ['ㅇ 정기수: 예산 조정 의견', '알려진 낱말(정기) + 이름 끝 글자'],
    ['ㅇ 조정자: 회의 진행 의견', '알려진 낱말(조정) + 이름 끝 글자'],
  ])('%s (%s) 는 이름표로도 표현으로도 남지 않는다', (line) => {
    expect(both(`# 회의 결과 보고\n\n□ 주요 발언\n\n ${line}\n`)).not.toMatch(NAMES);
    expect(both(`# 회의 결과 보고\n\n□ 주요 발언\n\n ${line}\n`)).not.toMatch(/○○/);
  });

  it('이름 꼴이어도 알려진 이름표 낱말("장소"·"기간"·"채주"·"공고명"·"지급일"·"신청자")은 남긴다', () => {
    const md = ['# 보고', '□ 개요', ' ㅇ 장소: 가온시청 소회의실', ' ㅇ 기 간: 2026. 1. 5. ~ 1. 9.', ' 5. 채주: 가온시 세무과', ' ㅇ 공고명: 가온시 청사 청소 용역', ' ㅇ 지급일: 매월 10일', ' ㅇ 신청자: 가온시 거주 주민'].join('\n');
    expect(skeletonOf(md)).toEqual(expect.arrayContaining([' ㅇ 장소:', ' ㅇ 기 간:', ' 5. 채주: 가온시 세무과', ' ㅇ 공고명:', ' ㅇ 지급일:', ' ㅇ 신청자:']));
    expect(phraseLines(md)).toEqual(expect.arrayContaining(['ㅇ 장소: 가온시청 소회의실', '○. 채주: 가온시 세무과']));
  });
});

describe('H1 이름 뒤 직위: 부서가 붙은 직위·뒤따르는 조사', () => {
  it.each([
    '□ 김가온 자치행정과장이 결과를 보고함',
    '김가온 과장이 회의를 주재하였다.',
    '사회는 이누리 총무팀장이 맡았다.',
    '□ 이진원 사회조정실장은 마약류 근절을 강조하였다',
    '박하늘 가온도서관장과 협의하였다.',
  ])('%s', (line) => {
    expect(both(`# 보고\n\n${line}\n`)).not.toMatch(NAMES);
  });

  it('이름 꼴이 아닌 낱말 뒤의 직위·직함 낱말은 그대로 둔다 ("3년간 봉사단장" · "거대한 시장과")', () => {
    const md = '# 보고\n\n□ 최근 3년간 봉사단장 및 봉사단원 현황\n\n중남미는 6억 5천만명의 거대한 시장과 성장 잠재력을 갖추었다.\n';
    expect(skeletonOf(md)).toContain('□ 최근 ○년간 봉사단장 및 봉사단원 현황');
    expect(phraseLines(md)).toContain('중남미는 ○억 ○천만명의 거대한 시장과 성장 잠재력을 갖추었다.');
  });
});

describe('H1 넣기 → 참고 글(AI 지시문)', () => {
  it('두 문서에 든 사람 이름이 참고 글에 실리지 않는다', async () => {
    const md = (n: number) => [
      `# 2026년 ${n}분기 주민자치 회의 결과 보고`, '', '□ 회의 개요', '', ` ㅇ 일시: 2026. ${n * 3}. 5.(목) 14:00`, '', ' ㅇ 장소: 가온시청 소회의실', '',
      '□ 주요 발언', '', ' ㅇ 김가온: 주민참여예산 확대 필요', '', ' ㅇ 이누리: 청년 공간 조성 건의', '', '□ 김가온 자치행정과장이 결과를 보고함', '',
      '김가온 과장이 회의를 주재하였다.', '', '사회는 이누리 총무팀장이 맡았다.', '', `다음 회의는 ${n + 1}분기에 열 예정이다.`,
    ].join('\n');
    const paths: string[] = [];
    for (const n of [1, 2]) {
      const p = join(env.work, `주민자치회의결과_${n}.hwpx`);
      writeFileSync(p, await hwpx(md(n)));
      paths.push(p);
    }
    const add = await call('org_corpus_add', { paths });
    expect(add.added).toBe(2);
    const ref = await call('org_corpus_reference', { kind: 'report' });
    expect(ref.text).not.toMatch(NAMES);
    // 구성·표현이 통째로 빠지지 않는다
    expect(ref.text).toMatch(/ㅇ 장소:/);
    expect(ref.text).toMatch(/다음 회의는 ○분기에 열 예정이다/);
  }, 60_000);

  it('옛 판이 저장한 뼈대·표현의 이름도 참고를 만들 때 다시 거른다', async () => {
    const idx = join(dataDir(), 'org-corpus', 'index.json');
    const c = JSON.parse(readFileSync(idx, 'utf8'));
    for (const d of c.docs) {
      d.skeleton = [...d.skeleton, '  ㅇ 박하늘:', '□ 김가온 자치행정과장이 결과를 보고함'];
      // 58차~ 표현 후보는 목록 밖 파일에 둔다: 옛 판 목록처럼 목록에 적으면 그 값을 쓴다
      d.lines = [...(d.lines ?? []), 'ㅇ 박하늘: 청년 공간 조성 건의', '김가온 과장이 회의를 주재하였다.'];
    }
    writeFileSync(idx, JSON.stringify(c));
    expect((await call('org_corpus_reference', { kind: 'report' })).text).not.toMatch(NAMES);
  }, 60_000);
});

describe('M1 목록이 깨지거나 목록에서 문서를 뺀 읽기', () => {
  it('목록이 멀쩡하고 뺀 문서가 없으면 목록에 없는 한 시간 넘은 사본은 그대로 치운다', async () => {
    const orphan = join(dataDir(), 'org-corpus', 'files', 'abcdef012345.hwpx');
    writeFileSync(orphan, 'PK');
    utimesSync(orphan, twoHoursAgo(), twoHoursAgo());
    await call('org_corpus_list', {});
    expect(existsSync(orphan)).toBe(false);
  }, 60_000);

  it('깨진 목록을 옮긴 읽기와 그다음 읽기가 넣어 둔 사본을 지우지 않는다', async () => {
    const p = join(env.work, '가온시_보고_깨짐.hwpx');
    writeFileSync(p, await hwpx('# 가온시 업무 보고\n\n□ 추진 배경\n\n ㅇ 가온시 업무를 정리한다.\n\n□ 추진 계획\n\n ㅇ 차례대로 한다.\n'));
    await call('org_corpus_add', { paths: [p] });
    const files = join(dataDir(), 'org-corpus', 'files');
    for (const f of readdirSync(files)) utimesSync(join(files, f), twoHoursAgo(), twoHoursAgo());
    const kept = readdirSync(files);
    writeFileSync(join(dataDir(), 'org-corpus', 'index.json'), '{"version":1,"docs":[');
    const v = await call('org_corpus_list', {});
    expect(v.notice).toMatch(/사본은 그대로/);
    expect(readdirSync(files)).toEqual(kept);
    // 목록이 옮겨져 없는 다음 읽기도 (옮겨 둔 목록에 적힌 문서의 사본은 둔다)
    await call('org_corpus_list', {});
    expect(readdirSync(files)).toEqual(kept);
  }, 60_000);

  it('모르는 갈래의 문서는 목록에 안 보여도 사본을 지우지 않고, 다른 문서를 넣어 저장해도 대표 견본·고른 표시와 함께 목록 파일에 남는다', async () => {
    const p = join(env.work, '가온시_보고_새갈래.hwpx');
    writeFileSync(p, await hwpx('# 가온시 새 갈래 보고\n\n□ 추진 배경\n\n ㅇ 새 갈래 문서를 정리한다.\n'));
    await call('org_corpus_add', { paths: [p] });
    const idx = join(dataDir(), 'org-corpus', 'index.json');
    const c = JSON.parse(readFileSync(idx, 'utf8'));
    const doc = c.docs[c.docs.length - 1];
    doc.kind = 'future_kind';
    c.exemplars.future_kind = doc.id;
    c.picked = [...(c.picked ?? []), 'future_kind'];
    writeFileSync(idx, JSON.stringify(c));
    const copy = join(dataDir(), 'org-corpus', 'files', `${doc.id}.hwpx`);
    utimesSync(copy, twoHoursAgo(), twoHoursAgo());
    const v = await call('org_corpus_list', {});
    expect(v.docs.some((d: { id: string }) => d.id === doc.id)).toBe(false);
    expect(existsSync(copy)).toBe(true);
    // 다른 문서를 넣으면 목록을 다시 쓴다: 모르는 갈래 문서도 그대로 적혀 있어야 다음 읽기가 고아로 보지 않는다
    const q = join(env.work, '가온시_보고_다른.hwpx');
    writeFileSync(q, await hwpx('# 가온시 다른 보고\n\n□ 추진 배경\n\n ㅇ 다른 문서를 정리한다.\n'));
    await call('org_corpus_add', { paths: [q] });
    const saved = JSON.parse(readFileSync(idx, 'utf8'));
    expect(saved.docs.filter((d: { id: string; kind: string }) => d.id === doc.id && d.kind === 'future_kind')).toHaveLength(1);
    expect(saved.exemplars.future_kind).toBe(doc.id);
    expect(saved.picked).toContain('future_kind');
    // 숨긴 문서가 있어도 목록에 없는 고아 사본 정리는 계속 돈다 (숨긴 문서의 사본은 둔다)
    const orphan = join(dataDir(), 'org-corpus', 'files', '0123456789ab.hwpx');
    writeFileSync(orphan, 'PK');
    utimesSync(orphan, twoHoursAgo(), twoHoursAgo());
    await call('org_corpus_list', {});
    expect(existsSync(copy)).toBe(true);
    expect(existsSync(orphan)).toBe(false);
  }, 60_000);
});

// 실문서(결재문서본문 4건): 결재란이 HTML 표로 읽혀 "주무관행정지원과장서울도서관장" 같은 직위 줄·"조유나이선희06/09" 같은 서명 줄이 제목이 되었다
const SIGNED = ['seoul/36264704', 'seoul2/36263365', 'seoul2/36267621', 'seoul2/36268220'];
const ONLY_TITLES = /^(?:[가-힣\d]*(?:주무관|과장|팀장|국장|관장|본부장|단장|센터장|소장|실장|원장|주사|사무관))+$/;
describe.skipIf(!hasCorpus('seoul', 'seoul2'))('L9 결재란 직위 줄은 제목이 아니다 (실문서)', () => {
  it('제목이 결재란 직위·서명 줄이 아니라 본문 제목이다', async () => {
    const paths = SIGNED.map((key) => {
      const [dir, id] = key.split('/');
      const f = readdirSync(corpus(dir)).find((x) => x.startsWith(id) && x.endsWith('.hwpx'))!;
      const p = join(env.work, `결재_${f}`);
      copyFileSync(corpus(`${dir}/${f}`), p);
      return p;
    });
    await call('org_corpus_add', { paths });
    const v = await call('org_corpus_list', {});
    const titles = v.docs.filter((d: { path: string }) => paths.includes(d.path)).map((d: { title: string }) => d.title);
    expect(titles).toHaveLength(4);
    for (const t of titles) {
      expect(t.replace(/\s+/g, '')).not.toMatch(ONLY_TITLES);
      expect(t).not.toMatch(/\d{2}\/\d{2}$/);
    }
    expect(titles).toEqual(expect.arrayContaining(['중대재해 예방 안전물품 구매 계획', '정비사업전문관리업자 신규등록 검토 보고']));
  }, 120_000);
});

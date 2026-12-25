/** kordoc 4.26.11 이 앞부분만 가린 주소의 남은 글 (97차 k46: 새 엔진을 올리기 전 검증에서 찾았다).
 *  엔진은 "지하1층 B02호" 의 층까지만 가리고, 한 주소에서 찾은 "101동 1004호" 를 문서 전체에서 가린다. 사본 손질이 그렇게 가린 글만 다시 보아
 *  "B02호"·"자양현대 6차" 를 주소로 알아보지 못했고, 한글 사본에 그대로 남은 채 남은 곳 0 으로 알렸다 → 원본 글에서 찾아 남은 글자만 가린다 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { markdownToHwpx, parse, redactMarkdown as kordocMarkdown, type RedactRule } from 'kordoc';
import { detailAfter, missedHits, redactForCloud, redactMarkdownCells, redactText } from '../src/core/redact/rules.js';
import { call, setupEnv } from './doc-helpers.js';
import { budget } from './cpu-time.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const rules: RedactRule[] = ['address'];
const BASE = '서울특별시 광진구 자양로 117';
const table = (...rows: string[]) => `# 전입 세대 명부\n\n| 번호 | 주소 | 비고 |\n| --- | --- | --- |\n${rows.map((r, i) => `| ${i + 1} | ${r} | 확인 |`).join('\n')}\n`;

/** 네 길로 가린 글: 외부 AI 로 보낼 글, 글 파일 사본, 한글 사본(엔진 + 손질), PDF 쪽 글 */
function fourWays(src: string): Record<string, string> {
  let copy = kordocMarkdown(src, { rules }).text;
  for (const h of [...missedHits(copy, rules, '●', src)].reverse()) copy = copy.slice(0, h.index) + h.masked + copy.slice(h.index + h.length);
  return {
    cloud: redactForCloud(src, { rules }).text,
    file: redactMarkdownCells(src, { rules, breaks: true }).text,
    hangul: copy,
    page: redactText(src.replace(/<br>/g, '\n').replace(/\|/g, ' '), { rules }).text,
  };
}

describe('엔진이 층·동에서 멈춘 주소', () => {
  it.each([
    [`${BASE} (자양동, 광진아파트) 지하1층 B02호`, 'B02'], [`${BASE} (자양동) 2층 A203호`, 'A203'], [`${BASE},<br>2층 A203호`, 'A203'],
    [`${BASE}, 2층 제A203호`, 'A203'], [`${BASE} 101동 B02호`, 'B02'],
  ])('%s: 네 길 모두 호까지 가린다', (address, secret) => {
    for (const [way, text] of Object.entries(fourWays(table(address)))) {
      expect(text, way).not.toContain(secret);
      expect(text, way).toContain('확인');
    }
  });

  it('시·구 이름 없는 주소도 표에서는 같다 (표가 없는 쪽 글에서는 전부터 알아보지 못한다)', () => {
    const { page: _, ...ways } = fourWays(table('자양로 117, 2층 제A203호'));
    for (const [way, text] of Object.entries(ways)) expect(text, way).not.toMatch(/자양로|203/);
  });

  it('층·동 뒤의 다른 글은 두고, 가릴 글이 남지 않았으면 아무것도 돌려주지 않는다', () => {
    const src = `${BASE}, 2층 세미나실에서 3호 안건을 다룬다`;
    expect(redactText(src, { rules }).text).toContain('세미나실에서 3호 안건을 다룬다');
    const plain = `${BASE}, 101동 1004호`;
    expect(missedHits(kordocMarkdown(plain, { rules }).text, rules, '●', plain)).toEqual([]);
  });
});

describe('번호 가운데서 줄이 바뀐 주소', () => {
  it.each([
    [`${BASE}, 101동 10<br>04호`, '●●● ●●●, ●●●● ●●<br>●●●'], [`${BASE}, 101동 1004<br>호`, '●●● ●●●, ●●●● ●●●●<br>●'], [`${BASE}, 101<br>동 1004호`, '●●● ●●●, ●●●<br>● ●●●●●'],
    [`${BASE}, 101동 2층 20<br>1호`, '●●● ●●●, ●●●● ●● ●●<br>●●'], [`${BASE}, 지하1층 B0<br>2호`, '●●● ●●●, ●●●● ●●<br>●●'],
    ['서울특별시 광진구 자양로 1<br>17, 101동 1004호', '●●● ●<br>●●, ●●●● ●●●●●'],
  ])('%s: 네 길 모두 끝까지 가린다', (address, masked) => {
    for (const [way, text] of Object.entries(fourWays(table(address)))) expect(text, way).toContain(`서울특별시 광진구 ${way === 'page' ? masked.replace('<br>', '\n') : masked} `);
  });

  it('옆 칸의 수와 다음 줄의 번호·목록은 붙여 보지 않는다', () => {
    const split = '서울특별시 광진구 자양로 1';
    for (const [base, next] of [[BASE, ' 10\n5호'], [BASE, ', 3층 59\n102호'], [BASE, ', 1004\n호텔 로비'], [BASE, '\n12, 3호 안건'], [split, '\n17, 주민 12명'], [split, '\n17명 참석']])
      expect(detailAfter(base + next, base.length), next).toBeUndefined();
  });
});

describe('호·층 바로 뒤의 이름과 부서', () => {
  // 세는 말·문서 이름을 첫머리만 보고 정해 "301호 이상봄" 을 "300호 이상" 으로 알았다 (엔진 4.26.11 과 앱의 보완 규칙 둘 다)
  it.each([
    ['301호', '이상봄 귀하'], ['301호', '이하솔'], ['12호', '정도담'], ['3층', '이상봄'], ['지하1층', '이하솔'], ['광진빌라 301호', '정도담'], ['101동 3층', '이상봄'],
    ['101동<br>301호', '안건빛'], ['3층<br>301호', '고시온'], ['12호', '문서담'], ['3층', '문서보관실'], ['301호', '건설교통과'], ['101동<br>301호', '건설과'], ['1층', '양식당'], ['301호', '세대구성원'], ['3층', '세대분리'], ['301호', '세대에서 누수'], ['3층', '세대의 창호'],
    // 조사와 이름 끝 글자가 같은 꼴은 이름으로 본다
    ['301호', '이상은'], ['12호', '이하이'], ['301호', '공고은'], ['301호', '이상인'], ['301호', '이하을'], ['12호', '정도을'],
    // 띄어 쓴 부서·방 이름과 탈을 적는 "이상"
    ['3층', '문서 보관실'], ['12호', '사건 접수실에서'], ['3층', '건물 관리사무소'], ['301호', '건설 사업부'], ['301호', '이상 없음'], ['12호', '이상 유무 확인'],
    // 문서 번호는 층으로 세지 않는다
    ['2층', '공고 게시판'], ['3층', '안건 심의'],
  ])('%s %s: 네 길 모두 호·층을 가리고 뒤 글은 둔다', (unit, next) => {
    for (const base of [BASE, '가온시 한빛로 123', `${BASE} (자양동)`]) for (const [way, text] of Object.entries(fourWays(table(`${base}, ${unit} ${next}`)))) {
      expect(text, `${way} ${base}`).not.toMatch(/\d+(?:호|층|동)/);
      expect(text, `${way} ${base}`).toContain(` ${next} `);
    }
  });

  it('온전한 세는 말·문서 이름 앞은 그대로다 (조사와 "하다·되다" 꼴까지)', () => {
    for (const rest of ['300호 이상', '300호 이상을', '300호 이하를 공급', '300호 이상 공급', '3층 규모 복지센터', '1호 안건 심의결과', '300호 규모의 공동주택', '300호 규모인', '300호 미만은', '300호 초과하는', '1,200호 공급', '1호 안건을 상정', '2호 서식은', '3층 건물의 용도', '2층 세대별 검침'])
      for (const [way, text] of Object.entries(fourWays(table(`${BASE}, ${rest}`)))) expect(text, way).toContain(`●●● ●●●, ${rest} `);
    for (const rest of ['제1호 의안의 건', '300호 규모', '제5호 도면은'])
      for (const [way, text] of Object.entries(fourWays(table(`${BASE}, 3층<br>${rest}`)))) expect(text, way).toContain(rest);
  });
});

/** 엔진은 꾸밈 표지를 없는 셈 치고 묶음 빈칸도 빈칸으로 보아 호·층 뒤의 낱말을 읽는다. 있는 그대로의 글만 본 앱은 엔진이 뺀 호수를 찾지 못했다 */
describe('상세주소 둘레의 꾸밈 표지와 특수 빈칸', () => {
  // [ ] 로 묶은 곳이 가려질 글
  it.each([
    '[자양로 117], **[301호]** 이상봄', '[자양로 117, 12호]** 이상봄', '[자양로 117], [3층] **이하솔**', '[자양로 117], <u>[101동 301호]</u> 이상봄',
    '[자양로 117], [101동] <u>[301호]</u> 세대주', '[자양로 117], [12호] <u>이상봄</u>', '[자양로 117] ([자양동]) **[301호]** 이상봄', '[자양로 117], ~~[12호]~~ 문서 보관실',
    // 각주 번호: 표지를 뺀 글만 보면 "301호1)" 이 되어 호가 아니다
    '[자양로 117], [301호]<sup>1)</sup>', '[자양로 117], [101동 3층]<sup>1)</sup>',
    '[자양로 117], [12호]\u00a0이상봄', '[자양로 117],\u2003[301호]\u2003이상봄', '[자양로 117]\u3000[12호]\u3000이하솔', '[자양로 117]，[광진빌라 301호] 이상봄',
  ])('%s', (marked) => {
    const lead = marked.includes('**') && !marked.includes(' **') ? '**' : '';
    const src = `${lead}서울특별시 광진구 ${marked.replace(/[[\]]/g, '')}`;
    const want = `${lead}서울특별시 광진구 ${marked.replace(/\[([^\]]*)\]/g, (_, s: string) => s.replace(/[가-힣\d]/g, '●'))}`;
    for (const [way, text] of Object.entries(fourWays(table(src)))) expect(text, way).toContain(` ${want} `);
    expect(redactText(src, { rules }).text).toBe(want);
  });

  it('세는 말 앞의 호·층은 굵게 적어도 그대로다', () => {
    for (const rest of ['**300호** 규모', '3층\u00a0건물', '**3층** 규모 복지센터'])
      for (const [way, text] of Object.entries(fourWays(table(`${BASE}, ${rest}`)))) expect(text, way).toContain(`●●● ●●●, ${rest} `);
  });

  it('긴 빈칸이 든 쪽 글도 바로 끝난다 (빈칸 8만 자에 3초였다)', () => {
    const t = performance.now();
    expect(redactText(`${BASE}${' '.repeat(200_000)}301호 이상봄\n끝`, { rules }).text).toMatch(/^서울특별시 광진구 ●●● ●●● /);
    expect(performance.now() - t).toBeLessThan(budget(5_000));
  });
});

describe('엔진이 뒷부분만 알아본 주소', () => {
  it('길 이름에서 줄이 바뀌고 괄호 참고항목이 붙은 주소: 앞줄의 길 이름까지 한 곳으로 가린다', () => {
    const src = table('서울특별시 광진구 능동로<br>3길 12-1 (자양동, 광진아파트) 101동 1004호');
    const { hangul: _, ...ways } = fourWays(src); // 한글 사본에는 길 이름이 남는다 (4.26.9 때도 같다)
    for (const [way, text] of Object.entries(ways)) expect(text, way).not.toMatch(/능동로|3길|12-1|자양동|1004/);
    expect(redactMarkdownCells(src, { rules, breaks: true }).hits).toHaveLength(1);
    // 엔진이 더 뒤까지 가린 주소와 합쳐도 가림 글자가 되풀이되지 않는다
    const longer = fourWays(table('서울특별시 광진구 능동로<br>3길 12-1 (자양동) 12호 홍가온'));
    for (const way of ['cloud', 'file']) expect(longer[way], way).toContain('| 서울특별시 광진구 ●●●<br>●● ●●-● (●●●) ●●● 홍가온 |');
  });

  it.each(['자양동 12<br>-3, 101동 1004호', '자양동 12-<br>3, 101동 1004호', '자양동 산 12<br>-3 101동 1004호', '자양동 1<br>2-3, 101동 1004호', '자양로 117<br>-2, 101동 1004호'])
  ('번지 가운데서 줄이 바뀐 %s: 네 길 모두 끝까지 가린다', (address) => {
    for (const city of ['서울특별시 광진구', '가온시']) for (const [way, text] of Object.entries(fourWays(table(`${city} ${address}`)))) {
      expect(text, `${way} ${city}`).not.toMatch(/101|1004|-\d/);
      expect(text, `${way} ${city}`).toContain('확인');
    }
  });

  it('다음 줄의 "-3층"·"- 3층"·"3명" 은 나머지 번지가 아니다', () => {
    for (const next of ['-3층 대회의실', '- 3층 대회의실', '3명, 101동 대표', '-3호 안건']) expect(detailAfter(`${BASE}\n${next}`, BASE.length), next).toBeUndefined();
  });
});

describe('엔진이 다른 주소에서 찾아 가린 동·호', () => {
  const src = '가온시 한빛로 123,<br>자양현대 6차 101동 1004호';
  const copy = src.replace('101동 1004호', '●●●● ●●●●●');

  it('원본에서 찾아 남은 글자만 가리고, 엔진이 이미 가린 토막을 함께 알려 준다', () => {
    const [h, ...rest] = missedHits(copy, rules, '●', src);
    expect(rest).toEqual([]);
    expect(copy.slice(0, h.index) + h.masked + copy.slice(h.index + h.length)).toBe('가온시 ●●● ●●●,<br>●●●● ●● ●●●● ●●●●●');
    expect(h.done).toEqual(['●●●● ●●●●●']);
  });

  it('앞 주소가 사본에 남아 있을 때만 앞 주소를 함께 준다 (남길 글 판정에 쓴다)', () => {
    const one = `${BASE} (자양동, 광진아파트) 지하1층 B02호`;
    const hidden = `서울특별시 광진구 ●●● ●●● (●●●, ●●●●●) ●●●● B02호`;
    expect(missedHits(hidden, rules, '●', one)).toEqual([expect.objectContaining({ tail: true, masked: '●●●●' })]);
    expect(missedHits(hidden, rules, '●', one)[0]).not.toHaveProperty('owner');
    expect(missedHits(one, rules, '●', one)[0]).toHaveProperty('owner');
  });

  it('원본과 줄이 맞지 않으면 가린 글에서 찾는다', () => {
    const masked = '주소: 서울특별시 광진구 ●●● ●●● (●●●) 101동 1004호';
    expect(missedHits(masked, rules, '●', `틀\n${masked}`).map((h) => h.masked)).toEqual(['●●●● ●●●●●']);
    expect(missedHits(masked, rules, '●', `주소: ${BASE} (중곡동) 다른 글`).map((h) => h.masked)).toEqual(['●●●● ●●●●●']);
  });
});

describe('PDF 쪽 글에서 건물번호 뒤에 줄이 바뀐 짧은 주소', () => {
  it.each(['제2층 1004호', '광진빌딩 301호', '지층 1호', '301호'])('자양로 117 / %s (자양동)', (detail) => {
    for (const comma of [',', '']) for (const nl of ['\n', '\r\n']) {
      const src = `번호 주소 비고\n1 자양로 117${comma}${nl}${detail} (자양동) 확인\n2 없음`;
      const { text, hits } = redactText(src, { rules });
      expect(text).toBe(src.replace(/자양로 117|제2층 1004호|광진빌딩 301호|지층 1호|301호|자양동/g, (s) => s.replace(/\S/g, '●')));
      expect(hits).toHaveLength(1);
    }
  });

  it('다음 줄이 상세주소와 동 이름이 아니면 그대로다', () => {
    for (const src of ['참가비 별도로 10\n3호 안건 (붙임 참조)', '배치도 2로 3,\n대회의실 (본관)']) expect(redactText(src, { rules }).text).toBe(src);
  });
});

/** 쪽 글은 한 주소가 어디서든 줄이 바뀐다(PDFium 은 \r\n 두 글자로 준다). 새 엔진은 상세주소를 같은 줄에서만 찾는다 */
describe('PDF 쪽 글에서 상세주소 가운데 줄이 바뀐 주소', () => {
  /** 가린 글이 기대한 꼴이고 줄바꿈·길이가 그대로인가. [ ] 로 묶은 곳이 가려질 글 */
  const check = (marked: string) => {
    for (const nl of ['\n', '\r\n']) {
      const src = marked.replace(/[[\]]/g, '').replace(/\n/g, nl);
      const want = marked.replace(/\[([^\]]*)\]/g, (_, s: string) => s.replace(/[^\s,()-]/g, '●')).replace(/\n/g, nl);
      expect(redactText(src, { rules }).text).toBe(want);
    }
  };

  it.each([
    '서울특별시 광진구 [자양로 117, 광진오피스텔\n1004호]에 거주하는 홍가온',
    '서울특별시 광진구 [자양로 117, 광진빌라\n201호]',
    '서울특별시 광진구 [자양로 117, 101동 10\n04호]',
    '서울특별시 광진구 [자양로 117 (자양동, 광진아파트\n) 101동 1004호] 확인',
    '서울특별시 광진구 [자양로 117, 자양현대 6차\n101동 1004호] 확인',
    '서울특별시 광진구 [자양동 12-3 광진빌라\n201호]',
    '서울특별시 광진구 [한빛대로\n2길 14(자양동)]',
    '[자양로 117, 광진빌딩\n301호 (자양동)] 확인',
    '주소: [자양로 117 (자양동,\n광진아파트) 101동 1004호] 확인',
    '서울특별시 광진구 [자양로 117 (자양동,\n광진아파트) 201호 (자양동)] 확인',
  ])('%s', (marked) => check(marked));

  it('층·호에서 줄이 끝나고 다음 줄이 건물·사건 같은 낱말로 시작해도 층·호를 가린다 (엔진은 "3층 건물" 처럼 세는 말로 읽었다)', () => {
    check('서울특별시 광진구 [자양로 117, 3층]\n건물 용도 변경');
    check('서울특별시 광진구 [자양로 117 광진빌딩 3호]\n사건번호 확인');
  });

  it('호수 가운데서 줄이 바뀌고 옆 칸이 세대원·이름이어도 끝까지 가린다 (엔진은 "300호 세대"·"300호 이상" 으로 읽었다)', () => {
    for (const next of ['세대원', '이상봄', '문서보관실']) {
      check(`서울특별시 광진구 [자양로 117, 1\n004호] ${next}`);
      check(`서울특별시 광진구 [자양로 117, 광진빌라 제A\n203호] ${next}`);
    }
  });

  it('다음 줄의 다른 글은 그대로다: 층·동 다음 줄의 문서 차례, 기본 주소 다음 줄의 안건·층·집 수', () => {
    check('장소: 서울특별시 광진구 [자양로 117, 3층]\n제1호 의안 회칙 개정');
    check('장소: 서울특별시 광진구 [자양로 117, 3층]\n\n3호차 배차');
    check('서울특별시 광진구 [자양로 117, 3층]\n2호 서식 제출');
    check('가온시 [한빛로 123 제101동]\n3호 안건 심의');
    for (const next of ['1호 안건 심의', '3층 대회의실', '300호 규모']) check(`서울특별시 광진구 [자양로 117]\n${next}`);
    // 문서 차례를 세는 말이 없으면 다음 줄의 호도 그 주소의 것이다
    check('서울특별시 광진구 [자양로 117, 3층\n2호] 김가온');
  });
});

describe('한글 문서 가리기', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  const run = async (name: string, md: string, keep?: string[], edit?: (part: string, text: string) => string) => {
    const path = join(env.work, `${name}.hwpx`);
    const zip = await JSZip.loadAsync(await markdownToHwpx(md));
    if (edit) for (const part of zip.file(/\.(xml|hpf|txt)$/)) zip.file(part.name, edit(part.name, await part.async('string')));
    writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));
    const dry = await call('redact', { path, rules, keep, dry_run: true });
    const r = await call('redact', { path, rules, keep });
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    const copy = await JSZip.loadAsync(readFileSync(r.output_path));
    const [first, info] = await Promise.all(['Preview/PrvText.txt', 'Contents/content.hpf'].map((f) => copy.file(f)!.async('string')));
    return { dry, r, body: back.markdown, first, info };
  };

  it('남은 글자까지 가리고, 주소 수를 미리 찾아보기와 같게 센다', async () => {
    const { dry, r, body, first } = await run('같은 동호', table(`${BASE},<br>101동 1004호`, '가온시 한빛로 123,<br>자양현대 6차 101동 1004호', `${BASE} (자양동, 광진아파트) 지하1층 B02호`, '101동 1004호'));
    for (const secret of ['자양', '한빛로', '6차', '1004', 'B02', '지하']) { expect(body, secret).not.toContain(secret); expect(first, secret).not.toContain(secret); }
    // 주소 셋과 따로 적힌 동·호 하나
    expect([dry.total, r.total, r.residual]).toEqual([4, 4, 0]);
  }, 60_000);

  it('굵은 호수와 전각 빈칸 뒤의 호수도 본문·첫 쪽 글·문서 정보에서 가리고, 다른 글의 같은 호는 둔다', async () => {
    // ※ 자리에 전각 빈칸을 글자로 넣고, 문서 정보에 같은 주소를 꾸밈 없이 적는다
    const { r, body, first, info } = await run('굵은 호수', table(`${BASE}, **301호** 이상봄`, `${BASE},※**12호**※이하솔`, '제12호 안건과 301호 규모'), undefined,
      (part, text) => text.replace(/※/g, '\u3000').replace('</opf:metadata>', part.endsWith('.hpf') ? `<opf:meta name="subject" content="text">${BASE}, 301호 이상봄</opf:meta></opf:metadata>` : '$&'));
    for (const text of [body, first]) {
      expect(text).not.toMatch(/301호\S* 이상봄|12호\S*\s이하솔/);
      expect(text).toContain('제12호 안건과 301호 규모');
    }
    expect(info).toContain('이상봄</opf:meta>');
    expect(info).not.toMatch(/자양로|301호/);
    expect(r.residual).toBe(0);
  }, 60_000);

  it('같은 주소를 한 줄로도 두 줄로도 적은 표에서 적은 수대로 센다 (첫 쪽 글에 들지 않는 자리라 파일 안의 걸림으로만 센다)', async () => {
    const lead = Array.from({ length: 30 }, (_, i) => `안내 문장 ${i + 1}번입니다. 첫 쪽 글을 채웁니다.`).join('\n\n');
    const one = `${BASE}, 101동 1004호`;
    const { dry, r, body } = await run('섞인 줄', `${lead}\n\n${table(one, one.replace(', ', ',<br>'), one)}`);
    expect(body).not.toMatch(/자양로|1004/);
    expect([dry.total, r.total, r.residual]).toEqual([3, 3, 0]);
  }, 60_000);

  it('남길 주소는 남기고, 동·호가 더 적힌 같은 주소는 통째로 가린다', async () => {
    const kept = `${BASE} (자양동, 광진아파트)`;
    const { r, body } = await run('남길 주소', table(`${kept} 지하1층 B02호`, kept), [kept]);
    expect(body.match(/자양로 117/g)).toHaveLength(1);
    expect(body).not.toContain('B02');
    expect([r.total, r.residual, r.kept]).toEqual([1, 0, 1]);
  }, 60_000);

  it('칸 안에서 줄이 갈린 남길 주소를 못 가린 곳으로 알리지 않는다', async () => {
    const { r, body } = await run('갈린 남길 주소', table(`${BASE}, 광진빌라<br>201호`, `${BASE}, 광진빌라<br>202호`), [`${BASE}, 광진빌라 201호`]);
    expect(body).toContain('201호');
    expect(body).not.toContain('202호');
    expect([r.total, r.residual, r.kept, r.notes ?? []]).toEqual([1, 0, 1, []]);
  }, 60_000);
});

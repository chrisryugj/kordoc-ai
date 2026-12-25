/** 가린 꼴이 같은 여러 사람의 값을 둘레의 낱말로 가려 되돌린다 (100차 k01, `infra/llm/mask-near.ts`).
 *  전에는 꼴이 같으면 되돌리지 않았고, 더 긴 가린 꼴의 뒷부분과 같은 꼴·줄이 바뀐 채 가려 둔 주소에는 다른 사람의 값이 들어갔다.
 *  실제 문서의 가린 글을 그대로 옮긴 답·고쳐 쓴 답 열한 꼴로 재면 되돌리지 못하거나 틀린 값이 든 자리가 있었다.
 *  근거가 없거나 엇갈리면 ● 로 남긴다: 틀린 값이 들어가는 것보다 낫다 */

import { describe, expect, it } from 'vitest';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';
import { besideCells, besideRows } from '../src/infra/llm/mask-near.js';
import { cpuMs } from './cpu-time.js';

const HEAD = '| 성명 | 부서 | 주소 | 연락처 |\n| --- | --- | --- | --- |\n';
/** 전화의 가린 꼴이 둘씩 같고 주소의 가린 꼴이 모두 같은 명부 */
const ROSTER = `${HEAD}| 김가온 | 총무과 | 서울특별시 광진구 자양로 117 | 010-2345-5678 |
| 이나래 | 세무과 | 서울특별시 광진구 구의로 118 | 010-8765-5678 |
| 박하늘 | 총무과 | 서울특별시 광진구 능동로 209 | 010-1111-2222 |`;
const roster = maskTable(ROSTER);
const ADDR = '서울특별시 광진구 ●●● ●●●';
const TEL = '010-●●●●-5678';

describe('가린 글을 그대로 옮긴 답', () => {
  it('가린 꼴이 같아도 줄마다 제 값으로 되돌린다', () => {
    expect(restoreWith(roster, maskForCloud(ROSTER))).toBe(ROSTER);
  });

  it('더 짧은 가린 꼴이 긴 꼴의 뒷부분과 같다', () => {
    const src = '| 성명 | 주소 |\n| --- | --- |\n| 김가온 | 서울특별시 광진구 자양로 117 |\n| 이나래 | 서울특별시 광진구 구의로 118 |\n| 박하늘 | 능동로 209 |';
    const table = maskTable(src);
    expect(restoreWith(table, maskForCloud(src))).toBe(src);
    expect(restoreWith(table, `김가온: ${ADDR}`)).toBe('김가온: 서울특별시 광진구 자양로 117');
    // 앞의 시·구 이름까지 맞는 긴 꼴을 두고 뒷부분에 박하늘의 주소를 넣지 않는다
    expect(restoreWith(table, `주소는 ${ADDR}입니다.`)).toBe(`주소는 ${ADDR}입니다.`);
  });

  it('줄이 바뀐 채 가려 둔 주소 자리에 다른 사람의 주소가 들어가지 않는다', () => {
    const src = '| 성명 | 주소 |\n| --- | --- |\n| 김가온 | 서울특별시 광진구 ●●● ●●●<br>●●●● ●●●●● |\n| 이나래 | 서울특별시 광진구 구의로 118 102동 1005호 |';
    const table = maskTable(src);
    const flat = `${ADDR} ●●●● ●●●●●`;
    expect(restoreWith(table, maskForCloud(src))).toBe(src);
    expect(restoreWith(table, `김가온 님의 주소는 ${flat}입니다.`)).toBe(`김가온 님의 주소는 ${flat}입니다.`);
    expect(restoreWith(table, `이나래 님의 주소는 ${flat}입니다.`)).toBe('이나래 님의 주소는 서울특별시 광진구 구의로 118 102동 1005호입니다.');
  });
});

describe('한 줄 명부를 고쳐 쓴 답', () => {
  it.each([
    [`- 이나래: ${ADDR}`, '- 이나래: 서울특별시 광진구 구의로 118'],
    [`성명: 이나래, 부서: 세무과, 주소: ${ADDR}, 연락처: ${TEL}`, '성명: 이나래, 부서: 세무과, 주소: 서울특별시 광진구 구의로 118, 연락처: 010-8765-5678'],
    [`| ${ADDR} | 이나래 |`, '| 서울특별시 광진구 구의로 118 | 이나래 |'],
    [`${ADDR}에 사는 이나래 님`, '서울특별시 광진구 구의로 118에 사는 이나래 님'],
    [`세무과 이나래 주무관의 전화는 ${TEL}입니다.`, '세무과 이나래 주무관의 전화는 010-8765-5678입니다.'],
    [`김가온 님은 ${ADDR}, 이나래 님은 ${ADDR}에 삽니다.`, '김가온 님은 서울특별시 광진구 자양로 117, 이나래 님은 서울특별시 광진구 구의로 118에 삽니다.'],
  ])('이름이 같은 줄에 있으면 되돌린다: %s', (answer, want) => {
    expect(restoreWith(roster, answer)).toBe(want);
  });

  it('시·도 이름을 빼고 옮긴 주소', () => {
    expect(restoreWith(roster, '이나래 님은 광진구 ●●● ●●●에 삽니다.')).toBe('이나래 님은 광진구 구의로 118에 삽니다.');
    expect(restoreWith(roster, '주소는 광진구 ●●● ●●●입니다.')).toBe('주소는 광진구 ●●● ●●●입니다.');
  });

  it.each([
    [`주소는 ${ADDR}입니다.`, '이름이 없다'],
    [`총무과 직원의 주소: ${ADDR}`, '총무과에 두 사람이 있다'],
    [`정다온: ${ADDR}`, '명부에 없는 이름이다'],
    [`세무과 정다온 주무관의 주소는 ${ADDR}입니다.`, '세무과는 이나래의 것이지만 이름이 다르다'],
    [`김가온·이나래의 주소: ${ADDR}`, '두 사람의 이름이 함께 있다'],
    [`${ADDR}\n이나래`, '이름이 다음 줄에 있다'],
  ])('어느 값인지 알 수 없으면 ● 로 남긴다: %s (%s)', (answer) => {
    expect(restoreWith(roster, answer)).toBe(answer);
  });
});

/** 사람마다 이름과 주소가 다른 줄에 있는 세로 서식 */
const card = (name: string, dept: string, addr: string, tel: string) => `### ${name}\n- 부서: ${dept}\n- 주소: ${addr}\n- 전화: ${tel}\n`;
const CARDS = ['# 비상 연락망\n', card('김가온', '총무과', '서울특별시 광진구 자양로 117', '010-2345-5678'), card('이나래', '세무과', '서울특별시 광진구 구의로 118', '010-8765-5678')].join('\n');
const sheet = (name: string, addr: string, tel: string) => `| 성명 | ${name} |\n| --- | --- |\n| 주소 | ${addr} |\n| 전화 | ${tel} |\n`;
const SHEETS = [sheet('김가온', '서울특별시 광진구 자양로 117', '010-2345-5678'), sheet('이나래', '서울특별시 광진구 구의로 118', '010-8765-5678')].join('\n');

describe('이름과 값이 다른 줄에 있는 서식', () => {
  it.each([['제목과 항목', CARDS], ['이름표와 값 두 열 표', SHEETS]])('%s: 가린 글을 그대로 옮긴 답', (_, src) => {
    expect(restoreWith(maskTable(src), maskForCloud(src))).toBe(src);
  });

  it.each([['제목과 항목', CARDS], ['이름표와 값 두 열 표', SHEETS]])('%s: 한 줄로 고쳐 쓴 답은 이름으로 정한다', (_, src) => {
    const table = maskTable(src);
    expect(restoreWith(table, `이나래 님의 주소는 ${ADDR}, 전화는 ${TEL}입니다.`)).toBe('이나래 님의 주소는 서울특별시 광진구 구의로 118, 전화는 010-8765-5678입니다.');
    expect(restoreWith(table, `| 김가온 | ${ADDR} | ${TEL} |\n| 이나래 | ${ADDR} | ${TEL} |`)).toBe('| 김가온 | 서울특별시 광진구 자양로 117 | 010-2345-5678 |\n| 이나래 | 서울특별시 광진구 구의로 118 | 010-8765-5678 |');
    expect(restoreWith(table, `주소: ${ADDR}`)).toBe(`주소: ${ADDR}`);
  });

  it('한 줄 명부를 사람마다 항목으로 펴 쓴 답', () => {
    const answer = `### 이나래\n- 주소: ${ADDR}\n- 연락처: ${TEL}\n\n### 김가온\n- 주소: ${ADDR}\n- 연락처: ${TEL}`;
    expect(restoreWith(roster, answer)).toBe('### 이나래\n- 주소: 서울특별시 광진구 구의로 118\n- 연락처: 010-8765-5678\n\n### 김가온\n- 주소: 서울특별시 광진구 자양로 117\n- 연락처: 010-2345-5678');
  });

  it('차례를 바꾸거나 모르는 사람의 묶음에 든 값', () => {
    const table = maskTable(CARDS);
    expect(restoreWith(table, `### 이나래\n- 전화: ${TEL}\n### 정다온\n- 전화: ${TEL}`)).toBe(`### 이나래\n- 전화: 010-8765-5678\n### 정다온\n- 전화: ${TEL}`);
  });
});

describe('JSON 답과 표로 넣는 값: 값 하나만 떼어 되돌린다', () => {
  it('다른 칸의 이름으로 정한다 (이름 칸이 뒤에 있어도)', () => {
    const cells: Array<[string, string]> = [['성명', '이나래'], ['주소', ADDR], ['연락처', TEL]];
    expect(cells.map(([, v], i) => restoreWith(roster, v, besideCells(cells, i)))).toEqual(['이나래', '서울특별시 광진구 구의로 118', '010-8765-5678']);
    const back: Array<[string, string]> = [['주소', ADDR], ['성명', '김가온']];
    expect(restoreWith(roster, ADDR, besideCells(back, 0))).toBe('서울특별시 광진구 자양로 117');
  });

  it('이름 칸이 없거나 명부에 없는 사람이면 ● 로 남긴다', () => {
    expect(restoreWith(roster, ADDR, besideCells([['주소', ADDR], ['부서', '총무과']], 0))).toBe(ADDR);
    expect(restoreWith(roster, ADDR, besideCells([['성명', '정다온'], ['주소', ADDR]], 1))).toBe(ADDR);
  });

  it('보낸 글에 없던 칸 이름은 모르는 사람의 이름으로 보지 않는다', () => {
    const cells: Array<[string, string]> = [['성명', '이나래'], ['현거주', ADDR]];
    expect(restoreWith(roster, ADDR, besideCells(cells, 1))).toBe('서울특별시 광진구 구의로 118');
  });

  it('표로 넣는 값은 같은 줄의 다른 칸으로 정한다', () => {
    const rows = [['성명', '주소'], ['이나래', ADDR], ['김가온', ADDR], ['정다온', ADDR]];
    expect(rows.map((r, i) => restoreWith(roster, r[1], besideRows(rows, i, 1)))).toEqual(['주소', '서울특별시 광진구 구의로 118', '서울특별시 광진구 자양로 117', ADDR]);
  });

  it('함께 본 글은 돌려주지 않는다', () => {
    expect(restoreWith(roster, `(${ADDR})`, { before: `이나래 ${TEL} `, after: ` ${TEL}` })).toBe('(서울특별시 광진구 구의로 118)');
  });
});

it('1만 줄 명부도 대응표 만들기와 되돌리기가 줄 수에 비례한다', () => {
  const name = (i: number) => `${'김이박최정강조윤장임'[i % 10]}${'가나다라마바사아자차'[Math.floor(i / 10) % 10]}${'온래늘솔봄별빛담든찬'[Math.floor(i / 100) % 10]}`;
  const row = (i: number) => `| ${i} | ${name(i)} | 서울특별시 광진구 자양로 ${100 + (i % 800)} | 010-${1000 + (i % 9000)}-${String(i % 50).padStart(4, '0')} |`;
  const run = (n: number) => {
    const src = `| 연번 | 성명 | 주소 | 연락처 |\n| --- | --- | --- | --- |\n${Array.from({ length: n }, (_, i) => row(i)).join('\n')}`;
    const sent = maskForCloud(src);
    let back = '';
    const used = cpuMs(() => { back = restoreWith(maskTable(src), sent); });
    expect(back).toBe(src);
    return used;
  };
  const small = Math.min(run(1_000), run(1_000));
  // 줄이 열 배면 열 배쯤이어야 한다. 제곱이면 백 배다
  expect(run(10_000)).toBeLessThan(Math.max(small, 20) * 35);
}, 60_000);

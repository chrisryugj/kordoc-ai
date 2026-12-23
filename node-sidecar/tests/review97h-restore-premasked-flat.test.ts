/** 사용자가 이미 가려 둔 주소와 한 줄로 편 가린 꼴 — 줄바꿈을 넘어 걸린 주소는 줄바꿈을 빈칸으로 바꾼 꼴도 대응표에 든다(r97 6회차).
 *  "사용자가 이미 가려 둔 자리" 판정은 글자 그대로 견주어, 줄이 바뀐 채 가려 둔 다른 사람의 주소("광진구 ●●● ●●●<br>●●●● ●●●●●")를
 *  답이 한 줄로 옮겨 적으면 그 자리에 꼴이 같은 다른 사람의 주소가 들어갔다 (r97 8회차) */

import { describe, it, expect } from 'vitest';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';

const HEAD = '| 성명 | 주소 |\n| --- | --- |\n';
const PRE = '서울특별시 광진구 ●●● ●●●<br>●●●● ●●●●●';
const FLAT = '서울특별시 광진구 ●●● ●●● ●●●● ●●●●●';

describe('이미 가려 둔 주소를 답이 한 줄로 옮겨 적어도 다른 사람의 주소로 바꾸지 않는다', () => {
  it('가려 둔 주소도, 가릴 주소도 칸 안에서 줄이 바뀐 명부', () => {
    const src = `${HEAD}| 김가온 | ${PRE} |\n| 이나래 | 서울특별시 광진구 구의로 118<br>102동 1005호 |`;
    const table = maskTable(src);
    expect(restoreWith(table, `김가온 님의 주소는 ${FLAT}입니다.`)).toBe(`김가온 님의 주소는 ${FLAT}입니다.`);
    // 가린 글을 그대로 실어 온 답은 전과 같다: 가려 둔 꼴과 글자까지 같아 어느 줄인지 알 수 없으니 둘 다 그대로 둔다
    expect(restoreWith(table, maskForCloud(src))).toBe(maskForCloud(src));
  });

  it('가릴 주소가 처음부터 한 줄이면 전처럼 되돌린다 (가린 글을 그대로 실어 온 답의 그 줄이 ● 로 남지 않게)', () => {
    const src = `${HEAD}| 김가온 | ${PRE} |\n| 이나래 | 서울특별시 광진구 구의로 118 102동 1005호 |`;
    expect(restoreWith(maskTable(src), maskForCloud(src))).toBe(src);
  });

  it('줄마다 가려 둔 이름은 주소의 가린 꼴과 같다고 보지 않는다', () => {
    const src = '참석자\n●●●\n●●●\n장소: 가온시 한빛로 123\n끝.';
    expect(restoreWith(maskTable(src), maskForCloud(src))).toBe(src);
    const cell = `${HEAD}| ●●●<br>●●● | 서울특별시 광진구 구의로 118<br>102동 1005호 |`;
    expect(restoreWith(maskTable(cell), maskForCloud(cell))).toBe(cell);
    expect(restoreWith(maskTable(cell), `주소는 ${FLAT}입니다.`)).toBe('주소는 서울특별시 광진구 구의로 118 102동 1005호입니다.');
  });

  it('실제 줄바꿈으로 갈린 채 가려 둔 주소', () => {
    const src = `전 소유자 주소: 서울특별시 광진구 ●●● ●●●\n●●●● ●●●●●\n현 소유자 주소: 서울특별시 광진구 구의로 118\n102동 1005호\n끝.`;
    expect(restoreWith(maskTable(src), `전 소유자는 ${FLAT}에 삽니다.`)).toBe(`전 소유자는 ${FLAT}에 삽니다.`);
  });

  it('가려 둔 자리가 없으면 전처럼 되돌린다', () => {
    const src = `${HEAD}| 이나래 | 서울특별시 광진구 구의로 118<br>102동 1005호 |`;
    expect(restoreWith(maskTable(src), `이나래 님의 주소는 ${FLAT}입니다.`)).toBe('이나래 님의 주소는 서울특별시 광진구 구의로 118 102동 1005호입니다.');
    const one = `${HEAD}| 이나래 | 서울특별시 광진구 구의로 118 102동 1005호 |`;
    expect(restoreWith(maskTable(one), `이나래: ${FLAT}`)).toBe('이나래: 서울특별시 광진구 구의로 118 102동 1005호');
  });
});

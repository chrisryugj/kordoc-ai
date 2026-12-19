/** 66차: 문서 찾기가 빈칸을 뺀 사본을 글자마다 이어 만들고 글자 자리를 숫자 배열에 두어 글 한 자에 약 57바이트가 쌓였다
 *  (30MB 한글 CSV 한 파일에 힙 111MB → 1,138MB, 힙 상한이 작은 PC 에서 엔진이 메모리 부족으로 죽음) */
import { describe, expect, it } from 'vitest';
import { findHits } from '../src/core/search/index.js';

const row = '2026-10-01,가온시청,총무과,홍가온,주무관,업무 협조 요청 회신,완료,비고 없음\n';

describe('문서 찾기', () => {
  it('큰 글 조각도 글 크기 정도의 메모리로 찾는다', () => {
    const text = row.repeat(Math.ceil(6e6 / row.length)) + '맨 끝 낱 말';
    const before = process.memoryUsage().heapUsed;
    const hits = findHits([{ text }], '끝낱말', 5);
    const grown = process.memoryUsage().heapUsed - before;
    expect(hits).toHaveLength(1);
    expect(grown).toBeLessThan(100 * 1024 * 1024);
  });

  it('빈칸·줄바꿈을 건너뛰고 영문 대소문자를 가리지 않으며 겹치지 않게 센다', () => {
    const chunks = [{ page: 2, text: '추진\n계 획과 추진계획, R&D·r&d (주)가온 aaa' }];
    expect(findHits(chunks, '추진 계획', 9).map((h) => h.page)).toEqual([2, 2]);
    expect(findHits(chunks, 'R&D', 9)).toHaveLength(2);
    expect(findHits(chunks, '(주)', 9)).toHaveLength(1);
    expect(findHits(chunks, 'aa', 9)).toHaveLength(1);
    expect(findHits(chunks, '   ', 9)).toEqual([]);
    expect(findHits(chunks, '.*', 9)).toEqual([]);
  });
});

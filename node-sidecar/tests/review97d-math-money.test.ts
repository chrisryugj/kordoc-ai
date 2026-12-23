/** 4회차: 금액의 "$" 둘 사이를 수식으로 읽어 그 사이의 표기를 풀지 않던 것.
 *  3회차에 맨 "$…$" 를 수식으로 보고 안을 그대로 두게 했다. kordoc 출력은 원문의 "$" 가 늘 "\$" 라 맞지만, 같은 함수가
 *  AI 답(대화 말풍선·AI 도구 결과·표로 뽑기·칸 채우기)과 글 파일(.md·.txt)에도 쓰인다. 거기서는 "$100\~$200" 의 "$" 가 금액이다 */

import { describe, it, expect } from 'vitest';
import { unescapeMd } from '../src/core/ai/docs.js';
import { unmarkDoc, unmarkMd } from '../src/core/converter/marks.js';
import { markdownToPlain } from '../src/core/converter/plain.js';

const R = String.raw;
// [받은 글, 풀린 글]
const MONEY: Array<[string, string]> = [
  [R`비용은 $100\~$200 입니다`, '비용은 $100~$200 입니다'],
  [R`가격 $5 \*특가\* 그리고 $10`, '가격 $5 *특가* 그리고 $10'],
  [R`A안 $5 \(부가세 별도\), B안 $10`, 'A안 $5 (부가세 별도), B안 $10'],
  [R`1\. 환율 $1 = 1,400원 2\. 수수료 $3`, '1. 환율 $1 = 1,400원 2. 수수료 $3'],
  [R`$5 와 $10 사이의 \*별표\*`, '$5 와 $10 사이의 *별표*'],
];
// kordoc 이 내는 수식 꼴 (코퍼스 2,280개: "$" 바로 안쪽에 빈칸이 없다)
const MATH = [
  R`수열 $\left \{ a _ { n } \right \}$이 모든 자연수 $n$에 대하여`,
  R`$f \left ( x \right ) = \begin{cases} 5x+a \\ x ^ { 2 } -a \end{cases}$`,
  R`집합 $X=\{1,2,3,4,5,6\}$에 대하여 $5$ 장의 카드`,
  R`$A = \left \{ x \right \} , \$ 5$`,
];

describe('금액의 "$" 는 수식이 아니다', () => {
  it.each(MONEY)('글만 보기·메신저용 복사·AI 답 말풍선: %s', (src, want) => {
    expect(markdownToPlain(src)).toBe(`${want}\n`);
  });

  it.each(MONEY)('문서 찾기·받은 공문 줄·AI 문서 글: %s', (src, want) => {
    expect(unmarkMd(src)).toBe(want);
    expect(unmarkDoc(src)).toBe(want);
    expect(unescapeMd(src)).toBe(want);
  });

  it('표 칸의 금액 사이 표기도 푼다', () => {
    expect(markdownToPlain(R`| 품목 | 단가 |` + '\n| --- | --- |\n' + R`| 사과 \(특\) $3 | 배 $5 \~ $7 |`)).toBe('품목\t단가\n사과 (특) $3\t배 $5 ~ $7\n');
  });

  it.each(MATH)('수식은 전과 같이 그대로 둔다: %s', (src) => {
    expect(markdownToPlain(src)).toBe(`${src}\n`);
    expect(unmarkMd(src)).toBe(src);
    expect(unescapeMd(src)).toBe(src);
  });

  it('한 줄에 수식과 금액이 같이 있어도 수식만 그대로 둔다', () => {
    const src = R`집합 $A = \left \{ x \right \}$ 의 값은 $5 \~ $10 이다`;
    expect(unmarkMd(src)).toBe(R`집합 $A = \left \{ x \right \}$ 의 값은 $5 ~ $10 이다`);
    expect(markdownToPlain(src)).toBe(R`집합 $A = \left \{ x \right \}$ 의 값은 $5 ~ $10 이다` + '\n');
  });
});

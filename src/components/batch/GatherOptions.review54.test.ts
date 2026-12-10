/** 54차 리뷰 COLLECT-ROSTER-COUNT: 문서 수합 옵션의 "부서 명단 (선택, N개 부서)" 수가 줄 수만 세어, 엔진이 독촉 대상을 고르는 명단 수와 달랐다
 *  (쉼표로 나눈 한 줄·엑셀에서 붙인 머리말 "부서명"·번호 붙은 줄) → 엔진과 같은 규칙(rosterFromText)으로 센다 */
import { describe, expect, it } from "vitest";
import { rosterCount } from "./GatherOptions";
// 엔진(dept.ts·gather.ts)이 쓰는 명단 규칙 정본 (dept.ts 는 Node 모듈을 불러 화면 타입 검사에 넣지 않는다)
import { rosterFromText } from "../../../node-sidecar/src/core/collect/roster-text";

describe("부서 명단 수", () => {
  for (const [what, text, n] of [
    ["한 줄에 쉼표로", "총무과, 기획예산과, 민원봉사과", 3],
    ["엑셀에서 머리줄째 붙여 넣음", "부서명\n총무과\n기획예산과", 2],
    ["번호 붙은 줄과 같은 이름", "1. 총무과\n2. 기획예산과\n총무과", 2],
  ] as const) {
    it(what, () => {
      expect(rosterCount(text)).toBe(n);
      expect(rosterCount(text)).toBe(rosterFromText(text).length);
    });
  }
});

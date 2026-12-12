import { describe, it, expect } from "vitest";
import { clashGroups, fillKey, placesByLabel } from "./places";

describe("62차 H1 칸 자리·이름 겹침", () => {
  it("엔진이 찾는 이름은 띄어쓰기·쌍점·괄호를 지운다", () => {
    expect(fillKey(" 성 명 : ")).toBe("성명");
    expect(fillKey("주민등록번호\n(법인등록번호)")).toBe("주민등록번호법인등록번호");
  });
  it("띄어쓰기만 다른 이름은 묶고, 같은 이름만 여러 곳인 칸은 묶지 않는다(입력 칸 하나가 앞 칸을 가리킨다)", () => {
    const g = clashGroups([{ label: "성명" }, { label: "주소" }, { label: "성 명" }, { label: "구분" }, { label: "구분" }]);
    expect(g.get("성명")).toEqual(["성명", "성 명"]);
    expect(g.get("성 명")).toEqual(["성명", "성 명"]);
    expect(g.has("주소")).toBe(false);
    expect(g.has("구분")).toBe(false);
  });
  it("칸 자리는 이름마다 앞 칸 하나(표 번호가 있으면 같이)", () => {
    expect(placesByLabel([
      { label: "성명", row: 5, col: 1, table: 0 },
      { label: "성명", row: 17, col: 1, table: 0 },
      { label: "주소", row: 2, col: 0 },
    ])).toEqual({ 성명: [{ row: 5, col: 1, table: 0 }], 주소: [{ row: 2, col: 0 }] });
  });
});
